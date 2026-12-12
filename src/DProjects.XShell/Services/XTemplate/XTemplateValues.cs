using System.Globalization;

namespace DProjects.XShell.Services.XTemplate {

    // Defines the shared scalar, numeric, date, and truthiness rules used by X Templates.
    internal static class XTemplateValues {

        // methods
        public static bool IsNumeric(object? value) {
            // Check whether the value is one of the runtime's supported numeric types.
            return value is byte or sbyte or short or ushort or int or uint or long or ulong or float or double or decimal;
        }
        public static bool IsTruthy(object? value) {
            // Apply X Template truthiness rules to the value.
            return value switch {
                null => false,
                bool boolean => boolean,
                string text => text.Length != 0,
                _ when IsNumeric(value) => NormalizeNumber(value) != 0,
                _ => true
            };
        }
        public static string ToScalarString(object? value) {
            // Convert a template scalar using culture-independent text rules.
            return value switch {
                null => string.Empty,
                bool boolean => boolean ? "true" : "false",
                string text => text,
                _ when IsNumeric(value) => NormalizeNumber(value).ToString("R", CultureInfo.InvariantCulture),
                DateTime dateTime => ToCanonicalUtcIsoString(ToUtcDateTimeOffset(dateTime)),
                DateTimeOffset dateTimeOffset => ToCanonicalUtcIsoString(dateTimeOffset),
                _ => throw new XTemplateValueException("Objects and collections cannot be converted to text")
            };
        }
        public static double ToNumber(object? value) {
            // Require a numeric scalar for expression arithmetic.
            return value is not null && IsNumeric(value) ? NormalizeNumber(value) : throw new XTemplateValueException("Numeric operands are required");
        }
        public static double NormalizeNumber(object value) {
            // Convert a value to the numeric representation used by X Templates.
            var number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            if (!double.IsFinite(number)) throw new XTemplateValueException("Numbers must be finite");
            return number == 0 ? 0 : number;
        }
        public static DateTimeOffset ToUtcDateTimeOffset(DateTime value) {
            // Treat unspecified values as UTC so the result does not depend on the machine time zone.
            var utc = value.Kind switch {
                DateTimeKind.Local => value.ToUniversalTime(),
                DateTimeKind.Unspecified => DateTime.SpecifyKind(value, DateTimeKind.Utc),
                _ => value
            };
            return new DateTimeOffset(utc);
        }
        public static string ToCanonicalUtcIsoString(DateTimeOffset value) {
            // Format the instant in the canonical UTC representation.
            return value.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        }
    }

    // Reports a value that the X Template runtime cannot represent or convert.
    internal sealed class XTemplateValueException : Exception {

        // ctor
        public XTemplateValueException(string message) : base(message) { }
    }
}
