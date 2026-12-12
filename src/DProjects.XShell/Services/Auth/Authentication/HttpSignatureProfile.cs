using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Parses and validates the XShell HTTP message-signature profile for the authentication handler.
    internal static partial class HttpSignatureProfile {

        // inner classes
        internal sealed record Input(string KeyId, string Algorithm, string Nonce, long Expires, byte[] Payload, byte[] Digest, byte[] Signature);

        // fields
        internal const string Ecdsa = "ecdsa-p256-sha256";
        internal const string Hmac = "hmac-sha256";
        internal const int MaximumBodyBytes = 8 * 1024 * 1024;
        private const int ClockSkewSeconds = 5;
        private static readonly HashSet<string> UnstableHeaders = new(StringComparer.Ordinal) {
            "accept-charset", "accept-encoding", "accept-language", "authentication-info", "connection", "content-length",
            "date", "dnt", "expect", "host", "keep-alive", "origin", "permissions-policy", "priority", "referer", "repr-digest",
            "set-cookie", "signature", "signature-input", "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"
        };

        // methods
        internal static bool IsCoveredHeader(string? name) {
            // Check whether a header can participate in the signature input.
            return name is { Length: > 0 and <= 128 } && HeaderName().IsMatch(name) && !UnstableHeaders.Contains(name) &&
            !name.StartsWith("sec-", StringComparison.Ordinal) && !name.StartsWith("proxy-", StringComparison.Ordinal) &&
            !name.StartsWith("access-control-request-", StringComparison.Ordinal);
        }
        internal static bool IsKeyId(string? keyId) {
            // Accept a key identifier only within the supported size and character range.
            return keyId is { Length: > 0 and <= 256 } && keyId.All(character => character is >= ' ' and <= '~');
        }
        internal static bool TryRead(HttpRequest request, HttpSignatureOptions options, long now, out Input input) {
            // Parse the signature metadata into a profile for verification.
            input = null!;
            // Use the original encoded target, including the query. A trusted proxy must preserve it byte for byte.
            if (!request.IsHttps || !string.Equals(request.Host.ToUriComponent(), options.Origin.Authority, StringComparison.OrdinalIgnoreCase) ||
                request.HttpContext.Features.Get<IHttpRequestFeature>()?.RawTarget is not { Length: > 0 } target ||
                target[0] != '/' || target.Contains('#') || target.Any(character => character is <= ' ' or > '~')) return false;

            // Parse one canonical XShell signature and one SHA-256 digest.
            var parameters = SingleHeader(request, "Signature-Input", 8192);
            var signature = SingleHeader(request, "Signature", 128);
            var digest = SingleHeader(request, "Content-Digest", 64);
            if (parameters == null || signature == null || digest == null) return false;
            var match = SignatureInput().Match(parameters);
            if (!match.Success || !TryBytes(signature, "xshell=:", 32, 64, out var signatureBytes) ||
                !TryBytes(digest, "sha-256=:", 32, 32, out var digestBytes)) return false;

            // Bound lifetime and enforce the profile's required components before constructing the signature base.
            var created = long.Parse(match.Groups["created"].Value, CultureInfo.InvariantCulture);
            var expires = long.Parse(match.Groups["expires"].Value, CultureInfo.InvariantCulture);
            if (expires <= created || expires - created > 60 || created > now + ClockSkewSeconds || expires <= now) return false;
            string[] fields = match.Groups["fields"].Value.Split(' ');
            if (fields.Length > 64 || fields.Distinct(StringComparer.Ordinal).Count() != fields.Length ||
                !fields.Contains("\"@method\"") || !fields.Contains("\"@target-uri\"") || !fields.Contains("\"content-digest\"") ||
                (request.Headers.ContainsKey("Content-Type") && !fields.Contains("\"content-type\"")) ||
                (request.Headers.ContainsKey("Content-Encoding") && !fields.Contains("\"content-encoding\"")) ||
                (request.Headers.ContainsKey("Content-Range") && !fields.Contains("\"content-range\"")) ||
                options.RequiredHeaders.Any(header => !fields.Contains($"\"{header}\""))) return false;

            // Preserve the serialized parameters and use the RFC field value combination rules.
            var payload = new StringBuilder();
            foreach (var field in fields) {
                var name = field[1..^1];
                var value = name switch {
                    "@method" => request.Method,
                    "@target-uri" => options.Origin.GetLeftPart(UriPartial.Authority) + target,
                    "content-digest" => digest,
                    "content-type" or "content-encoding" or "content-range" => SingleHeader(request, name, 8192),
                    _ => IsCoveredHeader(name) && request.Headers.TryGetValue(name, out var values) && values.Count > 0
                        ? string.Join(", ", values.Select(value => value?.Trim(' ', '\t'))) : null
                };
                if (value == null || value.Any(character => character is not '\t' and (< ' ' or > '~'))) return false;
                payload.Append(field).Append(": ").Append(value).Append('\n');
            }
            payload.Append("\"@signature-params\": ").Append(parameters.AsSpan("xshell=".Length));

            var keyId = EscapedString().Replace(match.Groups["key"].Value, "$1");
            if (!IsKeyId(keyId)) return false;
            input = new Input(keyId, match.Groups["algorithm"].Value, match.Groups["nonce"].Value, expires,
                Encoding.ASCII.GetBytes(payload.ToString()), digestBytes, signatureBytes);
            return true;
        }

        // methods private
        private static string? SingleHeader(HttpRequest request, string name, int maximum) {
            // Require an unambiguous single header value for signature processing.
            return request.Headers.TryGetValue(name, out var values) && values.Count == 1 && values[0] is { } value && value.Length <= maximum ? value : null;
        }
        private static bool TryBytes(string value, string prefix, int minimum, int maximum, out byte[] bytes) {
            // Decode signature material into bytes without accepting malformed input.
            bytes = [];
            return value.Length > prefix.Length + 1 && value.StartsWith(prefix, StringComparison.Ordinal) && value.EndsWith(':') &&
                Credentials.TryDecode(value[prefix.Length..^1], minimum, maximum, out bytes);
        }
        [GeneratedRegex("""\Axshell=\((?<fields>"[@a-z0-9!#$%&'*+.^_`|~-]+"(?: "[@a-z0-9!#$%&'*+.^_`|~-]+")*)\);created=(?<created>[0-9]{1,15});expires=(?<expires>[0-9]{1,15});nonce="(?<nonce>[A-Za-z0-9_-]{21}[AQgw])";alg="(?<algorithm>[a-z0-9-]{1,32})";keyid="(?<key>(?:[ !#-\[\]-~]|\\["\\]){1,512})";tag="xshell-v1"\z""")]
        private static partial Regex SignatureInput();
        [GeneratedRegex("""\\(["\\])""")]
        private static partial Regex EscapedString();
        [GeneratedRegex("""\A[a-z0-9!#$%&'*+.^_`|~-]+\z""")]
        private static partial Regex HeaderName();
    }
}
