using Microsoft.AspNetCore.Http;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Tracks recently accepted signatures so replay detection is shared across handlers.
    internal sealed class HttpSignatureReplayCache {

        // fields
        private const int Capacity = 65536;
        private readonly object mLock = new();
        private readonly HashSet<(string Credential, string Nonce)> mActive = [];
        private readonly PriorityQueue<(string Credential, string Nonce), long> mExpirations = new();

        // methods
        internal bool TryAccept(HttpContext context, string credential, string nonce, long expires, long now) {
            // Scheme handlers in the same request can verify the same enrolled key independently.
            var key = (credential, nonce);
            if (expires <= now) return false;
            if (context.Items.TryGetValue(this, out var accepted) && accepted is ValueTuple<string, string> previous && previous == key) return true;

            // Expire past entries under the same lock used to detect duplicates. Keep live entries when full.
            lock (mLock) {
                while (mExpirations.TryPeek(out var expired, out var stop) && stop <= now) {
                    mExpirations.Dequeue();
                    mActive.Remove(expired);
                }
                if (mActive.Count >= Capacity || !mActive.Add(key)) return false;
                mExpirations.Enqueue(key, expires);
            }
            context.Items[this] = key;
            return true;
        }
    }
}
