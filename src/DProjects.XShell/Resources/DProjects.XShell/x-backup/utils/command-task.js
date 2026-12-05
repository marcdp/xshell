import {BackupError, checkpoint} from "./limits.js";

const descriptions = {
    discovering: "Discovering browser storage…",
    exporting: "Reading selected storage…",
    compressing: "Creating ZIP archive…",
    encrypting: "Encrypting backup…",
    authenticating: "Authenticating backup…",
    validating: "Validating archive…",
    preparing: "Waiting for storage consumers…",
    "safety-backup": "Creating an encrypted safety backup…",
    "saving-safety-backup": "Waiting for confirmation that you saved the safety backup…",
    restoring: "Restoring selected resources…",
    complete: "Backup operation complete"
};

export function taskProgress(task) {
    // Use fixed stages and counters, never passwords, filenames or stored content.
    let active;
    return ({stage, value, max}) => {
        if (stage !== active) {
            // Task observers are synchronous; never pair a new stage with stale counters.
            active = stage;
            task.setProgress(null);
            task.setDescription(descriptions[stage]);
        }
        task.setProgress(value, max);
    };
}

export function readPassword(consume) {
    // Consume a private one-shot callback; do not put the password in Command's validated arguments.
    try { return consume(); }
    catch { throw new BackupError("password", "Could not read the backup password."); }
}

export function commandFailure(error, signal) {
    checkpoint(signal);
    if (error instanceof BackupError) throw error;
    throw new BackupError("command", "The backup operation failed.");
}

export function passwordSource(password) {
    // Support clearing the secret even if the Task is canceled before its handler starts.
    return {
        take() { const value = password; password = null; return value; },
        clear() { password = null; }
    };
}
