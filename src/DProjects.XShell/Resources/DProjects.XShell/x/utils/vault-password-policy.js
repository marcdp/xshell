// Mirror the worker policy without importing across independently versioned modules.
export const MIN_PASSWORD_LENGTH = 12;

export function meetsPasswordMinimum(password) {
    // Count Unicode code points without transforming the password or allocating a copy.
    let length = 0;
    for (const character of password) if (++length === MIN_PASSWORD_LENGTH) return true;
    return false;
}
