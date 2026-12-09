
// export
export function findObjectsPath(obj, keyToFind, valueToFind) {
    // Base case: if obj is not an object, return null
    if (typeof obj !== 'object' || obj === null) return null;
    for (const key in obj) {
        if (obj.hasOwnProperty(key)) {
            // If the key matches, return the current object
            if (key == keyToFind && obj[key] == valueToFind) {
                return [obj];
            }    
            // Recursively search within child objects
            if (typeof obj[key] === 'object') {
                const result = findObjectsPath(obj[key], keyToFind, valueToFind);
                if (result) {
                    if (!Array.isArray(obj)) result.unshift(obj);
                    return result;
                }
            }
        }
    }    
    // If no matching object is found, return null
    return null;
}

export function cloneDefaultValue(value) {
    // Clone objects and arrays while preserving primitive values.
    if (value === null || typeof value !== "object") return value;
    try {
        return structuredClone(value);
    } catch (error) {
        // Fall back to JSON for reactive proxies that structuredClone cannot copy.
        if (error?.name !== "DataCloneError") throw error;
        return JSON.parse(JSON.stringify(value));
    }
}
