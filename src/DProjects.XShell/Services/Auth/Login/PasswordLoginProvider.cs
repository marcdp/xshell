using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Login {

    // Registers a scoped password Login Provider and validates its identity and password dependencies at startup.
    public sealed class PasswordLoginProviderRegistrar : ILoginProviderRegistrar {

        // inner classes
        private sealed class Options { }

        // methods
        public void Register(IServiceCollection services, string id, RegistrarOptions options) {
            // Bind the empty options contract so unsupported settings receive the standard configuration diagnostic.
            options.Bind<Options>();

            // Use the same scoped validator and host budget as other password consumers.
            PasswordValidator.Add(services);
            var field = options.Path;
            services.AddSingleton(new StartupValidation(provider => {
                IdentityStoreRegistration.Validate(provider, field);
                StartupValidation.RequireService<IPasswordCredentialSource>(provider, field);
                StartupValidation.RequireService<IPasswordValidator>(provider, field);
            }));
            services.AddKeyedScoped<ILoginProvider>(id, (provider, _) => new PasswordLoginProvider(id,
                provider.GetRequiredService<IPasswordValidator>(), provider.GetRequiredService<IIdentityStore>()));
        }
    }

    // Verifies submitted credentials through the shared password validator without retaining transaction state.
    internal sealed class PasswordLoginProvider : ILoginProvider {

        // fields
        private static readonly LoginResponse FormResponse = new(LoginStatus.Challenge, challenge: new LoginChallenge(LoginChallenge.Form,
            JsonSerializer.SerializeToElement(new {
                type = "object",
                properties = new {
                    username = new { type = "string", title = "Username", minLength = 1, maxLength = PasswordValidator.MaxSubjectLength },
                    password = new { type = "string", title = "Password", writeOnly = true, minLength = 1, maxLength = PasswordValidator.MaxPasswordLength }
                },
                required = new[] { "username", "password" },
                additionalProperties = false
            })));
        private static readonly LoginResponse FailureResponse = new(LoginStatus.Failure, message: "Sign-in failed.");
        private readonly string mId;
        private readonly IPasswordValidator mValidator;
        private readonly IIdentityStore mStore;

        // ctor
        internal PasswordLoginProvider(string id, IPasswordValidator validator, IIdentityStore store) {
            mId = id;
            mValidator = validator;
            mStore = store;
        }

        // methods
        public async ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken = default) {
            // Recognize a stateless challenge request before attempting credential verification.
            cancellationToken.ThrowIfCancellationRequested();
            if (request.Transaction != null) return FailureResponse;
            if (request.Data is not { } data || data.GetPropertyCount() == 0) return FormResponse;

            // Requiring both named strings in exactly two properties rules out duplicates and extra fields.
            try {
                if (data.GetPropertyCount() != 2 || !data.TryGetProperty("username"u8, out var username) || username.ValueKind != JsonValueKind.String ||
                    !data.TryGetProperty("password"u8, out var passwordValue) || passwordValue.ValueKind != JsonValueKind.String) return FailureResponse;
                var subject = username.GetString()!;
                var password = passwordValue.GetString()!;
                if (!PasswordValidator.IsValidSubject(subject) || !PasswordValidator.IsValidPassword(password)) return FailureResponse;

                // Verify the exact submitted values and project only the current, authoritative store identity.
                var identity = await mValidator.ValidateAsync(subject, password, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                if (identity is { Enabled: true } && identity.Subject == subject) {
                    var principal = Credentials.CreateIdentityPrincipal(mId, mStore.Issuer, identity);
                    cancellationToken.ThrowIfCancellationRequested();
                    if (principal != null) return new LoginResponse(LoginStatus.Success, result: new LoginResult(principal));
                }
            } catch (Exception) {
                // Keep decoding and backing service errors private while honoring caller cancellation.
                cancellationToken.ThrowIfCancellationRequested();
            }
            return FailureResponse;
        }
    }
}
