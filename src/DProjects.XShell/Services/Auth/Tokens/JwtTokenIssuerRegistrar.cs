using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Configures the local JWT issuer and checks its store and signing keys before listening.
    public sealed class JwtTokenIssuerRegistrar : ITokenIssuerRegistrar {

        // inner classes
        private sealed class Options {
            public required string Issuer { get; init; }
            public required string Audience { get; init; }
            public string AccessTokenLifetime { get; init; } = "00:15:00";
            public required SigningOptions Signing { get; init; }
            [DisallowNull]
            public RefreshOptions? Refresh { get; init; }
        }
        private sealed class RefreshOptions {
            public required string Audience { get; init; }
            public string Lifetime { get; init; } = "7.00:00:00";
            public required SigningOptions Signing { get; init; }
        }
        private sealed class SigningOptions {
            public required string Algorithm { get; init; }
            public required string KeyId { get; init; }
            public required string PrivateKeyPem { get; init; }
        }

        // methods
        public void Register(IServiceCollection services, RegistrarOptions options) {
            // Bind private settings and constrain the lifetime to whole seconds between one second and one hour.
            var config = options.Bind<Options>();
            var field = options.Path;
            if (!IdentityRecord.IsIssuer(config.Issuer)) throw new ServerConfigurationException($"{field}.issuer: Expected a valid local issuer.");
            if (string.IsNullOrWhiteSpace(config.Audience)) throw new ServerConfigurationException($"{field}.audience: Expected a nonempty audience.");
            if (!TimeSpan.TryParseExact(config.AccessTokenLifetime, @"hh\:mm\:ss", CultureInfo.InvariantCulture, out var lifetime) ||
                lifetime < TimeSpan.FromSeconds(1) || lifetime > TimeSpan.FromHours(1)) {
                throw new ServerConfigurationException($"{field}.accessTokenLifetime: Expected hh:mm:ss between 00:00:01 and 01:00:00.");
            }
            JwtAccessToken.ValidateKeyOptions(config.Signing.Algorithm, config.Signing.KeyId, $"{field}.signing");

            // Give the host separate disposable signing resources and let each issuer scope resolve its own store.
            var (issuer, audience, keyId, privateKeyPem) = (config.Issuer, config.Audience, config.Signing.KeyId, config.Signing.PrivateKeyPem);
            services.TryAddSingleton(TimeProvider.System);
            services.AddSingleton(_ => new JwtTokenIssuer.SigningKey(
                JwtAccessToken.ImportKey(privateKeyPem, privateKey: true, $"{field}.signing.privateKeyPem"), keyId));
            if (config.Refresh is { } refresh) AddRefresh(services, refresh, config, lifetime, $"{field}.refresh");
            services.AddScoped<ITokenIssuer>(provider => new JwtTokenIssuer(provider.GetRequiredService<IIdentityStore>(),
                provider.GetRequiredService<JwtTokenIssuer.SigningKey>(), provider.GetRequiredService<TimeProvider>(), issuer, audience, lifetime,
                provider.GetService<JwtRefreshToken>()));
            services.AddSingleton(new StartupValidation(provider => {
                // Verify store trust and import signing material without exposing option values to diagnostics.
                var store = StartupValidation.RequireService<IIdentityStore>(provider, $"{field}.issuer");
                string storeIssuer;
                try {
                    storeIssuer = store.Issuer;
                } catch (Exception exception) when (exception is not OperationCanceledException) {
                    throw new ServerConfigurationException($"{field}.issuer: Could not read the Identity Store issuer.");
                }
                if (storeIssuer != issuer) throw new ServerConfigurationException($"{field}.issuer: Expected the configured Identity Store issuer.");
                provider.GetRequiredService<JwtTokenIssuer.SigningKey>();
                provider.GetService<JwtRefreshToken>();
            }));
        }

        // methods private
        private static void AddRefresh(IServiceCollection services, RefreshOptions refresh, Options config, TimeSpan accessLifetime, string field) {
            // Check the separate audience, key identifier and canonical whole-second lifetime before registering the profile.
            if (string.IsNullOrWhiteSpace(refresh.Audience) || refresh.Audience == config.Audience) {
                throw new ServerConfigurationException($"{field}.audience: Expected a nonempty audience distinct from the access audience.");
            }
            if (!TimeSpan.TryParseExact(refresh.Lifetime, "c", CultureInfo.InvariantCulture, out var lifetime) ||
                lifetime < accessLifetime || lifetime > TimeSpan.FromDays(30) || lifetime.Ticks % TimeSpan.TicksPerSecond != 0 ||
                lifetime.ToString("c", CultureInfo.InvariantCulture) != refresh.Lifetime) {
                throw new ServerConfigurationException($"{field}.lifetime: Expected [d.]hh:mm:ss at least as long as the access lifetime and at most 30 days.");
            }
            var (keyId, privateKeyPem) = (refresh.Signing.KeyId, refresh.Signing.PrivateKeyPem);
            JwtAccessToken.ValidateKeyOptions(refresh.Signing.Algorithm, keyId, $"{field}.signing");
            if (keyId == config.Signing.KeyId) throw new ServerConfigurationException($"{field}.signing.keyId: Expected a different key ID from access signing.");

            // Import the refresh key once and validate that its public point differs from the access key.
            var issuer = config.Issuer;
            var audience = refresh.Audience;
            var keyField = $"{field}.signing.privateKeyPem";
            services.AddKeyedSingleton(JwtRefreshToken.Type, (_, _) =>
                new JwtTokenIssuer.SigningKey(JwtAccessToken.ImportKey(privateKeyPem, privateKey: true, keyField), keyId));
            services.AddSingleton(provider => new JwtRefreshToken(provider.GetRequiredKeyedService<JwtTokenIssuer.SigningKey>(JwtRefreshToken.Type),
                provider.GetRequiredService<JwtTokenIssuer.SigningKey>(), provider.GetRequiredService<TimeProvider>(), issuer, audience, lifetime, keyField));
        }
    }
}
