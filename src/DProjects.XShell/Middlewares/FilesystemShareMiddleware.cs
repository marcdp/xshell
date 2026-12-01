using System.Text.Json;
using System.Text.Json.Serialization;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.Fs.Http;
using DProjects.Utils;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using FilesystemMiddleware = DProjects.Fs.Http.FilesystemHttpMiddleware;

namespace DProjects.XShell.Middlewares {

    public sealed class FilesystemShareMiddleware {

        // options
        public sealed class Options : FilesystemMiddleware.Options {
            [JsonConverter(typeof(AccessModeConverter))]
            public new FilesystemMiddleware.Modes Mode { get; init; } = FilesystemMiddleware.Modes.ReadOnly;
        }

        // vars
        private readonly FilesystemMiddleware mMiddleware;
        private readonly PathString mMountPath;

        // ctor
        public FilesystemShareMiddleware(RequestDelegate next, Options options, PathString mountPath, IFactoryByUrl<IFilesystem> factory) {
            // Keep the declarative path authoritative and preserve the provider's virtual root and option defaults.
            if (!string.IsNullOrEmpty(options.UrlPath)) throw new ArgumentException("Set the middleware declaration path instead of options.urlPath.");
            ArgumentException.ThrowIfNullOrWhiteSpace(options.FilesystemUrl);
            mMountPath = mountPath == "/" ? PathString.Empty : mountPath;
            var filesystemPath = PathUtils.NormalizeStrict(options.FilesystemPath);
            mMiddleware = new FilesystemMiddleware(next, factory, new FilesystemMiddleware.Options {
                UrlPath = mMountPath.Value ?? "", FilesystemUrl = options.FilesystemUrl, FilesystemPath = filesystemPath,
                Mode = options.Mode, AllowAnonymous = options.AllowAnonymous, AuthorizationPolicy = options.AuthorizationPolicy,
                AllowDefaultDocument = options.AllowDefaultDocument, AllowIfNotModifiedHeader = options.AllowIfNotModifiedHeader
            });
        }

        // methods
        public async Task InvokeAsync(HttpContext context, ILogger<IFilesystem> logger) {
            var request = context.Request;
            var relativePath = request.Path;

            // The dependency uses one URL prefix for routing, redirects, headers, and copy/move/sync source paths.
            var dependencyPath = mMountPath.Add(relativePath);
            var publicPathBase = request.PathBase;
            var publicPath = publicPathBase.Add(relativePath);
            context.Response.OnStarting(() => {
                var headers = context.Response.Headers;
                if (headers.ContainsKey(FilesystemHttp.HEADER_FS_PATH_PREFIX)) {
                    headers[FilesystemHttp.HEADER_FS_PATH_PREFIX] = publicPathBase.ToUriComponent();
                }
                if (context.Response.StatusCode == StatusCodes.Status302Found && headers.Location == dependencyPath.Value + "/") {
                    headers.Location = publicPath.ToUriComponent() + "/";
                }
                return Task.CompletedTask;
            });
            try {
                request.Path = dependencyPath;
                await mMiddleware.Invoke(context, logger);
            } finally {
                request.Path = relativePath;
            }
        }

        public sealed class AccessModeConverter : JsonConverter<FilesystemMiddleware.Modes> {
            public override FilesystemMiddleware.Modes Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) {
                // Preserve the existing case-sensitive string names.
                if (reader.TokenType != JsonTokenType.String) throw new JsonException();
                return reader.GetString() switch {
                    "readOnly" => FilesystemMiddleware.Modes.ReadOnly,
                    "readWrite" => FilesystemMiddleware.Modes.ReadWrite,
                    "writeOnly" => FilesystemMiddleware.Modes.WriteOnly,
                    _ => throw new JsonException()
                };
            }
            public override void Write(Utf8JsonWriter writer, FilesystemMiddleware.Modes value, JsonSerializerOptions options) =>
                writer.WriteStringValue(JsonNamingPolicy.CamelCase.ConvertName(value.ToString()));
        }
    }
}
