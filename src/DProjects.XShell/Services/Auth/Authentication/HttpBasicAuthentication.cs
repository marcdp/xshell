using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Registers Basic authentication and validates the services required for password verification.
    public sealed class HttpBasicAuthentication : IAuthenticationRegistrar {

        // inner classes
        private sealed class Options {
            public string Realm { get; init; } = "XShell";
        }

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
            // Validate and quote the independent realm for this named challenge.
            var realm = options.Bind<Options>().Realm;
            if (realm is not { Length: > 0 and <= 128 } || realm[0] == ' ' || realm[^1] == ' ' || realm.Any(c => c is < ' ' or > '~')) {
                throw new ServerConfigurationException($"{options.Path}.realm: Expected 1 to 128 printable ASCII characters without outer spaces.");
            }
            var quotedRealm = realm.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal);
            var challenge = $"Basic realm=\"{quotedRealm}\", charset=\"UTF-8\"";

            // Validate the request-scoped dependencies using the final service provider before listening.
            PasswordValidator.Add(builder.Services);
            var field = options.Path;
            builder.Services.AddSingleton(new StartupValidation(services => {
                IdentityStoreRegistration.Validate(services, field);
                StartupValidation.RequireService<IPasswordCredentialSource>(services, field);
                StartupValidation.RequireService<IPasswordValidator>(services, field);
            }));
            builder.AddScheme<HttpBasicOptions, HttpBasicHandler>(scheme, handler => handler.Challenge = challenge);
        }
    }

    // Carries the authentication challenge configured for the Basic handler.
    internal sealed class HttpBasicOptions : AuthenticationSchemeOptions {

        // props
        public string Challenge { get; set; } = "Basic realm=\"XShell\", charset=\"UTF-8\"";
    }

    // Checks Basic credentials through the password validator and returns the scheme's challenge when required.
    internal sealed class HttpBasicHandler(IOptionsMonitor<HttpBasicOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<HttpBasicOptions>(options, logger, encoder) {

        // fields
        private const string Failure = "Invalid Basic credentials.";
        private const int MaxDecodedLength = (PasswordValidator.MaxSubjectLength + PasswordValidator.MaxPasswordLength) * 3 + 1;
        private const int MaxEncodedLength = (MaxDecodedLength + 2) / 3 * 4;
        private static readonly UTF8Encoding Utf8 = new(false, true);

        // methods
        protected override async Task<AuthenticateResult> HandleAuthenticateAsync() {
            // Leave other Authorization schemes to their handlers and reject ambiguous Basic headers.
            var headers = Request.Headers.Authorization;
            if (!headers.Any(IsBasic)) return AuthenticateResult.NoResult();
            if (!Request.IsHttps || headers.Count != 1 || !TryReadCredentials(headers[0]!, out var subject, out var password)) {
                return AuthenticateResult.Fail(Failure);
            }

            // Resolve scoped services only for valid HTTPS credentials and keep provider failures generic.
            var services = Context.RequestServices;
            var cancellation = Context.RequestAborted;
            try {
                var validator = services.GetRequiredService<IPasswordValidator>();
                var identity = await validator.ValidateAsync(subject, password, cancellation);
                cancellation.ThrowIfCancellationRequested();
                if (identity is { Enabled: true } && identity.Subject == subject) {
                    var store = services.GetRequiredService<IIdentityStore>();
                    var principal = Credentials.CreateIdentityPrincipal(Scheme.Name, store.Issuer, identity);
                    if (principal != null) return AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name));
                }
            } catch (Exception) {
                cancellation.ThrowIfCancellationRequested();
            }
            return AuthenticateResult.Fail(Failure);
        }
        protected override Task HandleChallengeAsync(AuthenticationProperties properties) {
            // Avoid prompting clients to submit passwords over HTTP.
            if (Request.IsHttps) Response.Headers.Append("WWW-Authenticate", Options.Challenge);
            return base.HandleChallengeAsync(properties);
        }

        // methods private
        private static bool IsBasic(string? header) {
            // Recognize the Basic authentication scheme on the request.
            return header is { Length: >= 5 } &&
                header.AsSpan(0, 5).Equals("Basic", StringComparison.OrdinalIgnoreCase) &&
                (header.Length == 5 || header[5] is ' ' or '\t' or ',');
        }
        private static bool TryReadCredentials(string header, out string subject, out string password) {
            // Bound the credential token and allow spaces only between the scheme and token.
            subject = password = "";
            if (header.Length is <= 6 or > MaxEncodedLength + 16 || header[5] != ' ') return false;
            var token = header.AsSpan(6).TrimStart(' ');
            if (token.Length is 0 or > MaxEncodedLength || token.Length % 4 != 0) return false;

            // Decode canonical Base64 and strict UTF-8. Split on the first colon to allow colons in passwords.
            Span<byte> bytes = stackalloc byte[MaxDecodedLength];
            Span<char> encoded = stackalloc char[MaxEncodedLength];
            try {
                if (!Convert.TryFromBase64Chars(token, bytes, out var length) ||
                    !Convert.TryToBase64Chars(bytes[..length], encoded, out var written) || !token.SequenceEqual(encoded[..written])) return false;
                var value = bytes[..length];
                var separator = value.IndexOf((byte)':');
                if (separator <= 0 || separator == length - 1) return false;
                subject = Utf8.GetString(value[..separator]);
                password = Utf8.GetString(value[(separator + 1)..]);
                return PasswordValidator.IsValidSubject(subject) && PasswordValidator.IsValidPassword(password);
            } catch (DecoderFallbackException) {
                return false;
            } finally {
                CryptographicOperations.ZeroMemory(bytes);
                encoded.Clear();
            }
        }
    }
}
