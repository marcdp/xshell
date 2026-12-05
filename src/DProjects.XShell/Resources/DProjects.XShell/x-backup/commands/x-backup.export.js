import {commandFailure, readPassword, taskProgress} from "../utils/command-task.js";
import {observe} from "../utils/limits.js";

export default {
    contract: {
        label: "Create configuration backup",
        description: "Exports the selected Preferences or Vault databases to an encrypted .xbackup file.",
        execute: {
            parameters: [
                {name: "resources", type: "array", required: true},
                {name: "takePassword", type: "function", required: true, description: "One-shot reader for the backup password."},
                {name: "compression", type: "string", description: "auto (default) or store for maximum ZIP portability."},
                {name: "onDownload", type: "function", description: "Receives the filename and exact Blob URL expiry."}
            ],
            returns: {type: "string", format: "blob-url", description: "Encrypted backup URL. Revoke when done; expires after five minutes."}
        }
    },

    controller({task, backup}) {
        return {
            async execute(resources, takePassword, compression, onDownload) {
                try {
                    // Transfer no plaintext data to the Task or to its diagnostic output.
                    const {file, filename} = await backup.export({resources, compression, password: readPassword(takePassword),
                        signal: task.signal, onProgress: taskProgress(task)});
                    task.signal.throwIfAborted();
                    const url = URL.createObjectURL(file);
                    const revoke = () => {
                        URL.revokeObjectURL(url);
                        clearTimeout(expire);
                        task.signal.removeEventListener("abort", revoke);
                    };
                    const expiresAt = Date.now() + 300_000;
                    const expire = setTimeout(revoke, expiresAt - Date.now());
                    expire?.unref?.();
                    task.signal.addEventListener("abort", revoke, {once: true});
                    task.info("Encrypted .xbackup file created. Download it within five minutes.");
                    observe(onDownload, {filename, expiresAt});
                    return url;
                } catch (error) { commandFailure(error, task.signal); }
            }
        };
    }
};
