using System.Security.Cryptography;
using System.Threading.RateLimiting;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Passwords {

    /// <summary>Validates a password and returns the current enabled identity, or null on failure.</summary>
    public interface IPasswordValidator {
        ValueTask<IdentityRecord?> ValidateAsync(string subject, string password, CancellationToken cancellationToken = default);
    }

    // Verifies passwords for local identities and bounds the cost of verification attempts.
    internal sealed class PasswordValidator(IIdentityStore store, IPasswordCredentialSource credentials, PasswordValidator.Budget budget) : IPasswordValidator {

        // inner classes
        internal sealed class Budget : IDisposable {
            internal string DummyHash { get; } = HashPassword(Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
            internal ConcurrencyLimiter Concurrency { get; } = new(new ConcurrencyLimiterOptions { PermitLimit = 4, QueueLimit = 0 });
            internal TokenBucketRateLimiter Attempts { get; } = new(new TokenBucketRateLimiterOptions {
                TokenLimit = 16, TokensPerPeriod = 8, ReplenishmentPeriod = TimeSpan.FromSeconds(1), AutoReplenishment = true, QueueLimit = 0
            });

            public void Dispose() {
                // Release the resources held for the lifetime of this instance.
                Attempts.Dispose();
                Concurrency.Dispose();
            }
        }

        // fields
        internal const int MaxSubjectLength = 256;
        internal const int MaxPasswordLength = 512;
        private static readonly object HashUser = new();
        private static readonly PasswordHasher<object> Hasher = new(Options.Create(new PasswordHasherOptions {
            CompatibilityMode = PasswordHasherCompatibilityMode.IdentityV3, IterationCount = PasswordCredential.Iterations
        }));

        // methods
        internal static void Add(IServiceCollection services) {
            // Share the fixed-size budget across request scopes and password consumers within the host.
            services.TryAddSingleton<Budget>();
            services.TryAddScoped<IPasswordValidator>(provider => new PasswordValidator(provider.GetRequiredService<IIdentityStore>(),
                provider.GetRequiredService<IPasswordCredentialSource>(), provider.GetRequiredService<Budget>()));
        }
        internal static string HashPassword(string password) {
            // Produce a password verifier for the configured hashing scheme.
            return Hasher.HashPassword(HashUser, password);
        }
        internal static bool IsValidSubject(string? subject) {
            // Reject subjects outside the credential validator's input limits.
            return subject is { Length: <= MaxSubjectLength } &&
                IdentityRecord.IsIdentifier(subject) && !subject.Contains(':');
        }
        internal static bool IsValidPassword(string? password) {
            // Bound password input before performing credential verification.
            return password is { Length: > 0 and <= MaxPasswordLength } && !password.Any(char.IsControl);
        }
        public async ValueTask<IdentityRecord?> ValidateAsync(string subject, string password, CancellationToken cancellationToken = default) {
            // Reject excess work without a queue or any buckets keyed by user-supplied values.
            cancellationToken.ThrowIfCancellationRequested();
            if (!IsValidSubject(subject) || !IsValidPassword(password)) return null;
            using var slot = budget.Concurrency.AttemptAcquire();
            if (!slot.IsAcquired) return null;
            using var attempt = budget.Attempts.AttemptAcquire();
            if (!attempt.IsAcquired) return null;

            // Perform the same hash work on a missing verifier and keep provider failures private.
            try {
                var credential = await credentials.FindAsync(subject, cancellationToken);
                var identity = await store.FindAsync(subject, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                var result = Hasher.VerifyHashedPassword(HashUser, credential?.Hash ?? budget.DummyHash, password);
                cancellationToken.ThrowIfCancellationRequested();
                return credential != null && result != PasswordVerificationResult.Failed && identity is { Enabled: true } &&
                    identity.Subject == subject ? identity : null;
            } catch (Exception) {
                cancellationToken.ThrowIfCancellationRequested();
                return null;
            }
        }
    }
}
