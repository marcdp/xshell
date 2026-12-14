namespace DProjects.XShell.Services.Auth.Login {

    // Processes exchanges for an interactive authentication workflow.
    public interface ILoginProvider {
        ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken = default);
    }
}
