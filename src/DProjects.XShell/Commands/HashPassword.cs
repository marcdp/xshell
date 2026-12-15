using DProjects.Commands;
using DProjects.Commands.Attributes;
using DProjects.XShell.Services.Auth.Passwords;

namespace DProjects.XShell.Commands {

    // Implements the provisioning command that emits a password verifier for the local identity store.
    [Description("Generate a salted Identity Store password hash from a hidden terminal prompt")]
    [Synopsis("xshell hash-password", "Enter and confirm the password at an interactive terminal")]
    public sealed class HashPassword(IEnvironment environment) : ICommand {

        // fields
        [Argument(0, "Password to hash (omit to prompt for interactive input)", "")]
        public string? Password { get; private set; } = default!;

        // methods
        public async Task<int> ExecuteAsync(CancellationToken cancellationToken) {
            // Read only from an interactive terminal. Keep stdout reserved for the verifier.
            if (Console.IsInputRedirected) {
                await environment.Err.WriteLineAsync("Run hash-password in an interactive terminal.");
                return Errors.ERROR_INVALID_ARGUMENTS;
            }
            // read password
            string? password = Password;
            if (string.IsNullOrEmpty(password)) { 
                await environment.Err.WriteAsync("Password: ");
                password = ReadPassword(cancellationToken);
                await environment.Err.WriteLineAsync("");
                if (!PasswordValidator.IsValidPassword(password)) {
                    await environment.Err.WriteLineAsync("Use 1 to 512 characters without control characters.");
                    return Errors.ERROR_INVALID_ARGUMENTS;
                }
                await environment.Err.WriteAsync("Confirm password: ");
                var confirmation = ReadPassword(cancellationToken);
                await environment.Err.WriteLineAsync("");
                if (password != confirmation) {
                    await environment.Err.WriteLineAsync("Passwords did not match.");
                    return Errors.ERROR_INVALID_ARGUMENTS;
                }
                cancellationToken.ThrowIfCancellationRequested();
            }
            // hash password and write to stdout
            var passwordHashed = PasswordValidator.HashPassword(password!);
            await environment.Out.WriteLineAsync(passwordHashed);
            // return
            return 0;
        }

        // methods private
        private static string? ReadPassword(CancellationToken cancellationToken) {
            // Suppress terminal echo and bound the input buffer, including while editing a long input.
            Span<char> buffer = stackalloc char[PasswordValidator.MaxPasswordLength];
            var length = 0;
            try {
                while (true) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var key = Console.ReadKey(intercept: true);
                    if (key.Key == ConsoleKey.Enter) return length <= buffer.Length ? new string(buffer[..length]) : null;
                    if (key.Key == ConsoleKey.Backspace) {
                        if (length > 0) length--;
                    } else if (key.KeyChar != '\0') {
                        if (length < buffer.Length) buffer[length] = key.KeyChar;
                        length++;
                    }
                }
            } finally {
                buffer.Clear();
            }
        }
    }
}
