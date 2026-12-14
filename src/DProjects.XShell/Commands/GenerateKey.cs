using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Serialization;

using DProjects.Commands;
using DProjects.Commands.Attributes;

namespace DProjects.XShell.Commands {

    // Provisions independent signing and verification keys for administrators.
    [Description("Generate a cryptographic key pair and export the public key by default")]
    [Synopsis("xshell generate-key --algorithm ES256 [--format pem|json] [--include-private] [--output <file>]", "Generate a new P-256 key pair")]
    [Example("xshell generate-key --algorithm ES256 --format json --include-private --output keys.json", "Save both keys and their key ID to a new file")]
    public sealed class GenerateKey(IEnvironment environment) : ICommand {

        // fields
        private const UnixFileMode PrivateUnixMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        private static readonly JsonSerializerOptions JsonOptions = new() {
            WriteIndented = true,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        // props
        [Flag('a', "Cryptographic algorithm (ES256)", null)]
        public string Algorithm { get; init; } = "";
        [Flag('f', "Output format (pem or json)", "pem")]
        public string Format { get; init; } = "pem";
        [Flag('p', "Include the unencrypted private key", false)]
        public bool IncludePrivate { get; init; }
        // Preserve the difference between an omitted destination and an explicitly empty one.
        [Flag('o', "Destination file (standard output when omitted)", new string[0])]
        public string[] Output { get; init; } = [];

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Validate all options before generating or exporting any key material.
            cancellationToken.ThrowIfCancellationRequested();
            var error = Algorithm != "ES256" ? "Unsupported algorithm. Use ES256."
                : Format is not ("pem" or "json") ? "Unsupported output format. Use pem or json."
                : Output.Length > 1 || (Output.Length == 1 && string.IsNullOrWhiteSpace(Output[0])) ? "Supply a single nonempty --output file path."
                : null;
            if (error != null) {
                await environment.Err.WriteLineAsync(error);
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
            string? path;
            try {
                path = Output.Length == 0 ? null : Path.GetFullPath(Output[0]);
                if (path != null && (Path.GetFileName(path).Length == 0 ||
                    (OperatingSystem.IsWindows() && path.AsSpan(Path.GetPathRoot(path)!.Length).Contains(':')))) {
                    throw new ArgumentException();
                }
            } catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException) {
                await environment.Err.WriteLineAsync("Supply a valid --output file path.");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }

            // Export private material only when explicitly selected and keep diagnostics off stdout.
            try {
                if (path == null && IncludePrivate) {
                    await environment.Err.WriteLineAsync("Warning: Writing an unencrypted private key to standard output.");
                }
                cancellationToken.ThrowIfCancellationRequested();
                var representation = GenerateRepresentation();
                if (path == null) {
                    await environment.Out.CreateTextWriter().WriteLineAsync(representation.AsMemory(), cancellationToken);
                } else {
                    await WriteFileAsync(path, (writer, token) => writer.WriteLineAsync(representation.AsMemory(), token), cancellationToken);
                }
                return 0;
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or NotSupportedException or
                System.ComponentModel.Win32Exception or System.Security.SecurityException) {
                await environment.Err.WriteLineAsync(path == null ? "Could not write key output."
                    : "Could not write a new key file. Check that the destination does not exist and supports the required permissions.");
                return Errors.ERROR_GENERIC;
            } catch (CryptographicException) {
                await environment.Err.WriteLineAsync("Could not generate or export the requested key pair.");
                return Errors.ERROR_GENERIC;
            }
        }

        internal async Task WriteFileAsync(string path, Func<TextWriter, CancellationToken, Task> write, CancellationToken cancellationToken) {
            // Create exclusively and remove only a file opened by this invocation if writing fails.
            cancellationToken.ThrowIfCancellationRequested();
            var created = false;
            var completed = false;
            try {
                using var identity = IncludePrivate && OperatingSystem.IsWindows() ? WindowsIdentity.GetCurrent() : null;
                var options = new FileStreamOptions {
                    Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None, Options = FileOptions.Asynchronous
                };
                if (!OperatingSystem.IsWindows() && IncludePrivate) options.UnixCreateMode = PrivateUnixMode;
                await using (var stream = identity != null && OperatingSystem.IsWindows() ? CreateWindowsPrivateFile(path, identity) : new FileStream(path, options)) {
                    created = true;

                    // Fail before writing key bytes if the filesystem could not enforce the requested protection.
                    if (IncludePrivate) {
                        if (OperatingSystem.IsWindows()) VerifyWindowsPrivateFile(stream, identity!);
                        else if (File.GetUnixFileMode(stream.SafeFileHandle) != PrivateUnixMode) throw new UnauthorizedAccessException();
                    }
                    await using var writer = new StreamWriter(stream, leaveOpen: true);
                    await write(writer, cancellationToken);
                    await writer.FlushAsync(cancellationToken);
                }
                cancellationToken.ThrowIfCancellationRequested();
                completed = true;
            } finally {
                if (created && !completed) {
                    // Report failed cleanup without replacing the original write failure or cancellation.
                    try {
                        File.Delete(path);
                    } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                        await environment.Err.WriteLineAsync("Could not remove the incomplete key file.");
                    }
                }
            }
        }

        // methods private
        private string GenerateRepresentation() {
            // Derive the ID from the same public DER encoded in the PEM, independent of the private key.
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var publicKeyDer = key.ExportSubjectPublicKeyInfo();
            var publicKeyPem = PemEncoding.WriteString("PUBLIC KEY", publicKeyDer);
            var privateKeyPem = IncludePrivate ? key.ExportPkcs8PrivateKeyPem() : null;
            if (Format == "pem") return privateKeyPem == null ? publicKeyPem : privateKeyPem + "\n" + publicKeyPem;
            var keyId = "p256-" + Convert.ToHexStringLower(SHA256.HashData(publicKeyDer));
            return JsonSerializer.Serialize(new { algorithm = Algorithm, keyId, privateKeyPem, publicKeyPem }, JsonOptions);
        }
        [System.Runtime.Versioning.SupportedOSPlatform("windows")]
        private static FileStream CreateWindowsPrivateFile(string path, WindowsIdentity identity) {
            // Install a protected, owner-only DACL as part of the exclusive create operation.
            var user = identity.User ?? throw new UnauthorizedAccessException();
            var security = new FileSecurity();
            security.SetOwner(user);
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, AccessControlType.Allow));
            return new FileInfo(path).Create(FileMode.CreateNew, FileSystemRights.FullControl, FileShare.None, 4096, FileOptions.Asynchronous, security);
        }
        [System.Runtime.Versioning.SupportedOSPlatform("windows")]
        private static void VerifyWindowsPrivateFile(FileStream stream, WindowsIdentity identity) {
            // Read the ACL through the open handle so protection is verified on the file that receives the bytes.
            var security = stream.GetAccessControl();
            var rules = security.GetAccessRules(includeExplicit: true, includeInherited: true, typeof(SecurityIdentifier));
            if (!Equals(security.GetOwner(typeof(SecurityIdentifier)), identity.User) ||
                !security.AreAccessRulesProtected || rules.Count != 1 || rules[0] is not FileSystemAccessRule rule ||
                !rule.IdentityReference.Equals(identity.User) || rule.FileSystemRights != FileSystemRights.FullControl ||
                rule.AccessControlType != AccessControlType.Allow) {
                throw new UnauthorizedAccessException();
            }
        }
    }
}
