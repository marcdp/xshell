using System.Security.Claims;
using DProjects.XShell.Endpoints;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Authorization {

    // Evaluates mount policies while tracking the authentication state associated with each request.
    internal static class MountAuthorization {

        // inner classes
        private sealed class MountAuthenticationResultFeature : IAuthenticateResultFeature {
            public AuthenticateResult? AuthenticateResult { get; set; }
        }

        internal readonly record struct AuthenticationState(ClaimsPrincipal User, AuthenticateResult? Result) {
            internal static AuthenticationState Capture(HttpContext context) {
                // Save the request principal and native authentication result before evaluating a mount.
                return new(context.User,
                    context.Features.Get<IAuthenticateResultFeature>()?.AuthenticateResult);
            }
            internal void Restore(HttpContext context) {
                // Changing HttpContext.User can clear the native default result and its ticket properties.
                var feature = context.Features.Get<IAuthenticateResultFeature>();
                if (feature == null && Result != null) {
                    // A named policy can authenticate successfully without a default ticket feature.
                    context.Features.Set<IAuthenticateResultFeature>(new MountAuthenticationResultFeature { AuthenticateResult = Result });
                } else if (feature is MountAuthenticationResultFeature && Result == null) {
                    context.Features.Set<IAuthenticateResultFeature>(null);
                } else if (feature != null && !ReferenceEquals(feature.AuthenticateResult, Result)) {
                    feature.AuthenticateResult = Result;
                }
                if (!ReferenceEquals(context.User, User)) context.User = User;
            }
        }

        // fields
        private static readonly object PrincipalsKey = new();

        // methods
        internal static void Use(IApplicationBuilder app, MiddlewareRegistration[] registrations, AuthorizationPolicy?[] policies,
            EndpointRegistration[] endpoints, IReadOnlyDictionary<string, AuthorizationPolicy> namedPolicies) {
            // Guard protected URLs before any functional middleware, including earlier catch-alls or SPA fallback.
            var mounts = registrations.Select((registration, index) => (Registration: registration, Policy: policies[index]))
                .Where(mount => mount.Policy != null).ToArray();
            var endpointMounts = endpoints.Where(endpoint => endpoint.PreservesMountAuthorization)
                .Select(endpoint => (Endpoint: endpoint, Policy: namedPolicies[endpoint.Authorization!])).ToArray();
            if (mounts.Length == 0 && endpointMounts.Length == 0) return;
            app.Use(next => async context => {
                // Native authorization covers a selected service route. Retain the former Me prefix gate on other routes.
                var matching = mounts.Where(mount => mount.Registration.Matches(context.Request.Path))
                    .Select(mount => (Registration: (MiddlewareRegistration?)mount.Registration, Policy: mount.Policy!))
                    .Concat(endpointMounts.Where(mount => mount.Endpoint.MatchesOutsideGroup(context))
                        .Select(mount => (Registration: (MiddlewareRegistration?)null, mount.Policy))).ToArray();
                if (matching.Length == 0) {
                    await next(context);
                    return;
                }

                // Prevent a shared cache from serving an authenticated response without running the gate.
                context.Response.OnStarting(() => {
                    context.Response.Headers.CacheControl = "private, no-store";
                    return Task.CompletedTask;
                });

                // Evaluate each policy independently against the incoming principal and full request target.
                var evaluator = context.RequestServices.GetRequiredService<IPolicyEvaluator>();
                var response = context.RequestServices.GetRequiredService<IAuthorizationMiddlewareResultHandler>();
                var original = AuthenticationState.Capture(context);
                var evaluated = new Dictionary<AuthorizationPolicy, AuthenticationState>();
                var principals = new Dictionary<MiddlewareRegistration, AuthenticationState>();
                foreach (var (registration, policy) in matching) {
                    if (evaluated.TryGetValue(policy, out var principal)) {
                        if (registration != null) principals.Add(registration, principal);
                        continue;
                    }
                    try {
                        var authentication = await evaluator.AuthenticateAsync(policy, context);
                        var result = await evaluator.AuthorizeAsync(policy, authentication, context, context);
                        if (!result.Succeeded) {
                            await response.HandleAsync(_ => Task.CompletedTask, context, policy, result);
                            return;
                        }
                        var authorized = new AuthenticationState(context.User, authentication.Succeeded ? authentication : null);
                        evaluated.Add(policy, authorized);
                        if (registration != null) principals.Add(registration, authorized);
                    } finally {
                        original.Restore(context);
                    }
                }
                context.Items[PrincipalsKey] = principals;
                try {
                    await next(context);
                } finally {
                    context.Items.Remove(PrincipalsKey);
                }
            });
        }
        internal static bool TryGetAuthentication(HttpContext context, MiddlewareRegistration registration, out AuthenticationState state) {
            // If a request path was rewritten after the gate, an unevaluated protected branch stays closed.
            state = default;
            if (context.Items.TryGetValue(PrincipalsKey, out var item) &&
                ((Dictionary<MiddlewareRegistration, AuthenticationState>)item!).TryGetValue(registration, out state)) return true;
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return false;
        }
    }
}
