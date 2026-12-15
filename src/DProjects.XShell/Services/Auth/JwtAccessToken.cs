using System.Security.Cryptography;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth {

    // Defines the local access-token profile shared by the issuer and explicit JWT Bearer trust.
    internal static class JwtAccessToken {

        // fields
        internal const string Type = "at+jwt";
        internal const string Algorithm = SecurityAlgorithms.EcdsaSha256;

        // methods
        internal static void ValidateKeyOptions(string algorithm, string keyId, string field) {
            // Require one supported algorithm and an exact identifier at both ends of the trust relationship.
            if (algorithm != Algorithm) throw new ServerConfigurationException($"{field}.algorithm: Expected ES256.");
            if (!AuthRegistration.IsName(keyId)) throw new ServerConfigurationException($"{field}.keyId: Expected a valid key ID.");
        }
        internal static ECDsa ImportKey(string pem, bool privateKey, string field) {
            // Share strict SPKI parsing with HTTP Signature verification.
            if (!privateKey) return Credentials.ImportP256PublicKey(pem, out _) ?? throw InvalidKey(privateKey, field);

            // Require exactly one private PEM block before letting the platform import it.
            var input = pem.AsSpan();
            if (!PemEncoding.TryFind(input, out var fields) || !input[..fields.Location.Start].Trim().IsEmpty ||
                !input[fields.Location.End..].Trim().IsEmpty ||
                input[fields.Label] is not ("PRIVATE KEY" or "EC PRIVATE KEY")) {
                throw InvalidKey(privateKey, field);
            }

            var key = ECDsa.Create();
            try {
                key.ImportFromPem(input);
                // Require the named P-256 curve, including when another curve has the same key size.
                if (key.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value) throw InvalidKey(privateKey, field);
                return key;
            } catch (Exception exception) {
                // Release failed imports and strip platform diagnostics that can refer to key material.
                key.Dispose();
                if (exception is CryptographicException or ArgumentException or NotSupportedException) throw InvalidKey(privateKey, field);
                throw;
            }
        }

        // methods private
        private static ServerConfigurationException InvalidKey(bool privateKey, string field) {
            // Describe the accepted key format without surfacing loader details.
            return new ServerConfigurationException($"{field}: Expected a single P-256 {(privateKey ? "private" : "public")} key in PEM format.");
        }
    }
}
