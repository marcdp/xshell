using System.Collections;
using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.XTemplate {

    // Implements the value transformations available in X Template expression pipelines.
    internal static partial class XTemplateTransformers {

        // fields
        private const int MaximumDigits = 15;
        private static readonly IReadOnlyDictionary<string, (int Digits, string Symbol)> Currencies = new Dictionary<string, (int, string)> {
            ["EUR"] = (2, "€"), ["USD"] = (2, "$"), ["JPY"] = (0, "¥"), ["GBP"] = (2, "£"), ["CAD"] = (2, "CA$"), ["AUD"] = (2, "A$"), ["CHF"] = (2, "CHF"), ["CNY"] = (2, "CN¥"), ["KRW"] = (0, "₩")
        };
        private static readonly JsonSerializerOptions JsonOptions = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        private static readonly string[] PatternTokens = ["yyyy", "MMMM", "MMM", "MM", "dd", "HH", "mm", "ss", "M", "d", "H"];

        // methods
        public static object? Apply(string name, object? input, IReadOnlyList<object?> arguments, string? locale, int offset, XTemplateObjectAccess? objectAccess = null) {
            // Dispatch the named transformer while retaining the expression offset for errors.
            if (name == "stringify") return Stringify(input, arguments, objectAccess, offset);
            if (name == "json_stringify") return JsonStringify(input, arguments, objectAccess, offset, "json_stringify");
            if (input == null) return null;
            return name switch {
                "json_parse" => JsonParse(input, arguments, offset),
                "number" => Number(input, arguments, GetCulture(locale, offset), offset),
                "percent" => Percent(input, arguments, GetCulture(locale, offset), offset),
                "currency" => Currency(input, arguments, GetCulture(locale, offset), offset),
                "upper" => String(input, arguments, GetCulture(locale, offset), offset, true),
                "lower" => String(input, arguments, GetCulture(locale, offset), offset, false),
                "trim" => Trim(input, arguments, offset),
                "slug" => Slug(input, arguments, offset),
                "startsWith" => StartsWith(input, arguments, offset),
                "endsWith" => EndsWith(input, arguments, offset),
                "contains" => Contains(input, arguments, offset),
                "date" => Date(input, arguments, GetCulture(locale, offset), offset),
                "datetime" => DateTime(input, arguments, GetCulture(locale, offset), offset),
                "time" => Time(input, arguments, GetCulture(locale, offset), offset),
                _ => throw Error($"Unknown transformer '{name}'", offset)
            };
        }

        // methods private
        private static string Stringify(object? input, IReadOnlyList<object?> arguments, XTemplateObjectAccess? objectAccess, int offset) {
            // Convert the value to text using template scalar formatting.
            RequireCount("stringify", arguments, 0, 0, offset);
            if (input == null) return string.Empty;
            if (input is bool or string || XTemplateValues.IsNumeric(input)) {
                try { return XTemplateValues.ToScalarString(input); }
                catch (XTemplateValueException) { throw Error("Transformer 'stringify' received a value that cannot be converted to text", offset); }
            }
            return JsonStringify(input, arguments, objectAccess, offset, "stringify");
        }
        private static string JsonStringify(object? input, IReadOnlyList<object?> arguments, XTemplateObjectAccess? objectAccess, int offset, string name) {
            // Normalize supported template values before serializing them as JSON.
            RequireCount(name, arguments, 0, 0, offset);
            try {
                var value = JsonValue(input, objectAccess, new HashSet<object>(ReferenceEqualityComparer.Instance));
                return JsonSerializer.Serialize(value, JsonOptions);
            } catch (Exception) { throw Error($"Transformer '{name}' received a value that cannot be serialized", offset); }
        }
        private static object? JsonParse(object input, IReadOnlyList<object?> arguments, int offset) {
            // Read JSON and convert it to values supported by the template runtime.
            RequireCount("json_parse", arguments, 0, 0, offset);
            if (input is not string text) throw Error("Transformer 'json_parse' requires a string input", offset);
            try {
                using var document = JsonDocument.Parse(text);
                return JsonValue(document.RootElement);
            } catch (JsonException) { throw Error("Transformer 'json_parse' received invalid JSON", offset); }
        }
        private static object? JsonValue(object? value, XTemplateObjectAccess? objectAccess, HashSet<object> visiting) {
            // Convert the value between JSON and the template runtime's supported data types.
            if (value == null || value is bool or string) return value;
            if (value is char character) return character.ToString();
            if (XTemplateValues.IsNumeric(value)) return XTemplateValues.NormalizeNumber(value);
            // Track the active recursion path so shared objects are accepted and cycles are rejected.
            if (!visiting.Add(value)) throw new JsonException("Cyclic XTemplate value");
            try {
                if (value is IDictionary dictionary) {
                    var result = new Dictionary<string, object?>(StringComparer.Ordinal);
                    foreach (DictionaryEntry entry in dictionary) {
                        if (entry.Key is not string key) throw new NotSupportedException("XTemplate JSON objects require string keys");
                        result[key] = JsonValue(entry.Value, objectAccess, visiting);
                    }
                    return result;
                }
                if (value is IReadOnlyDictionary<string, object?> readonlyDictionary) {
                    var result = new Dictionary<string, object?>(StringComparer.Ordinal);
                    foreach (var entry in readonlyDictionary) result[entry.Key] = JsonValue(entry.Value, objectAccess, visiting);
                    return result;
                }
                if (objectAccess?.CanAdapt(value) == true) {
                    var result = new Dictionary<string, object?>(StringComparer.Ordinal);
                    foreach (var member in objectAccess.GetMembers(value)) result[member.Key] = JsonValue(member.Value, objectAccess, visiting);
                    return result;
                }
                if (value is IEnumerable collection) {
                    return collection.Cast<object?>().Select(item => JsonValue(item, objectAccess, visiting)).ToArray();
                }
                throw new NotSupportedException("Unsupported XTemplate JSON value");
            } finally { visiting.Remove(value); }
        }
        private static object? JsonValue(JsonElement value) {
            // Convert the value between JSON and the template runtime's supported data types.
            return value.ValueKind switch {
                JsonValueKind.Null => null,
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.String => value.GetString(),
                JsonValueKind.Number => JsonNumber(value),
                JsonValueKind.Array => value.EnumerateArray().Select(JsonValue).ToArray(),
                JsonValueKind.Object => JsonObject(value),
                _ => throw new JsonException("Unsupported JSON value")
            };
        }
        private static double JsonNumber(JsonElement value) {
            // Represent a parsed JSON number with the template's numeric type.
            if (!value.TryGetDouble(out var number) || !double.IsFinite(number)) {
                throw new JsonException("JSON number is outside the XTemplate numeric range");
            }
            return number == 0 ? 0 : number;
        }
        private static Dictionary<string, object?> JsonObject(JsonElement value) {
            // Convert JSON object members recursively into template values.
            var result = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var property in value.EnumerateObject()) result[property.Name] = JsonValue(property.Value);
            return result;
        }
        private static string Number(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format a numeric input using the selected locale and precision.
            RequireCount("number", arguments, 0, 1, offset);
            int? digits = arguments.Count == 0 ? null : Digits(arguments[0], offset);
            return FormatNumber(InputNumber(input, "number", offset), digits, culture, offset);
        }
        private static string Percent(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format a proportion as a percentage using the active locale.
            RequireCount("percent", arguments, 0, 1, offset);
            int? digits = arguments.Count == 0 ? null : Digits(arguments[0], offset);
            var percentage = InputNumber(input, "percent", offset) * 100;
            if (!double.IsFinite(percentage)) throw Error("Transformer 'percent' produced a non-finite intermediate result", offset);
            var rounded = Round(percentage, digits);
            var text = FormatNumber(Math.Abs(rounded), digits, culture, offset);
            var numberFormat = culture.NumberFormat;
            return ApplyPercentPattern(text, numberFormat.PercentSymbol, rounded < 0, numberFormat);
        }
        private static string Currency(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format a numeric amount with the requested currency and locale.
            RequireCount("currency", arguments, 1, 2, offset);
            if (arguments[0] is not string code || !CurrencyCode().IsMatch(code) || !Currencies.TryGetValue(code, out var currency)) throw Error("Transformer 'currency' requires a supported uppercase ISO 4217 currency code", offset);
            var digits = arguments.Count == 2 ? Digits(arguments[1], offset) : currency.Digits;
            var numberFormat = (NumberFormatInfo)culture.NumberFormat.Clone();
            numberFormat.CurrencySymbol = currency.Symbol;
            numberFormat.CurrencyDecimalDigits = digits;
            NormalizeCurrencyPattern(culture, numberFormat);
            return Round(InputNumber(input, "currency", offset), digits).ToString("C", numberFormat).Replace(" ", "\u00A0", StringComparison.Ordinal);
        }
        private static string String(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset, bool upper) {
            // Format a scalar using the string transformer's conversion rules.
            RequireCount(upper ? "upper" : "lower", arguments, 0, 0, offset);
            if (input is not string text) throw Error($"Transformer '{(upper ? "upper" : "lower")}' requires a string input", offset);
            return upper ? text.ToUpper(culture) : text.ToLower(culture);
        }
        private static string Trim(object input, IReadOnlyList<object?> arguments, int offset) {
            // Trim text after validating the input and arguments.
            RequireCount("trim", arguments, 0, 0, offset);
            if (input is not string text) throw Error("Transformer 'trim' requires a string input", offset);
            return text.Trim();
        }
        private static string Slug(object input, IReadOnlyList<object?> arguments, int offset) {
            // Convert text into a normalized slug using the template's character rules.
            RequireCount("slug", arguments, 0, 0, offset);
            if (input is not string text) throw Error("Transformer 'slug' requires a string input", offset);

            // remove all Unicode mark categories after compatibility decomposition.
            var unmarked = new StringBuilder();
            foreach (var rune in text.Normalize(NormalizationForm.FormKD).EnumerateRunes()) {
                var category = Rune.GetUnicodeCategory(rune);
                if (category is not (UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark or UnicodeCategory.EnclosingMark)) unmarked.Append(rune.ToString());
            }

            // lowercase invariantly, then collapse every run outside Unicode letters and numbers.
            var result = new StringBuilder();
            var separator = false;
            foreach (var rune in unmarked.ToString().ToLowerInvariant().EnumerateRunes()) {
                var category = Rune.GetUnicodeCategory(rune);
                if (category is UnicodeCategory.UppercaseLetter or UnicodeCategory.LowercaseLetter or UnicodeCategory.TitlecaseLetter or UnicodeCategory.ModifierLetter or UnicodeCategory.OtherLetter
                    or UnicodeCategory.DecimalDigitNumber or UnicodeCategory.LetterNumber or UnicodeCategory.OtherNumber) {
                    if (separator && result.Length > 0) result.Append('-');
                    result.Append(rune.ToString());
                    separator = false;
                } else {
                    separator = true;
                }
            }
            return result.ToString();
        }
        private static bool StartsWith(object input, IReadOnlyList<object?> arguments, int offset) {
            // Test for an ordinal prefix after validating the operands.
            return StringPredicate(input, arguments, "startsWith", (text, value) => text.StartsWith(value, StringComparison.Ordinal), offset);
        }
        private static bool EndsWith(object input, IReadOnlyList<object?> arguments, int offset) {
            // Test for an ordinal suffix after validating the operands.
            return StringPredicate(input, arguments, "endsWith", (text, value) => text.EndsWith(value, StringComparison.Ordinal), offset);
        }
        private static bool Contains(object input, IReadOnlyList<object?> arguments, int offset) {
            // Test for an ordinal substring after validating the operands.
            return StringPredicate(input, arguments, "contains", (text, value) => text.Contains(value, StringComparison.Ordinal), offset);
        }
        private static string Date(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format the date portion of a supported input value.
            var value = ParseDate(input, offset, true);
            return FormatPattern(value, Pattern(arguments, "date", offset), culture, true, false, offset);
        }
        private static string DateTime(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format date and time together for the selected locale and pattern.
            var value = ParseDate(input, offset, false);
            return FormatPattern(value, Pattern(arguments, "datetime", offset), culture, true, true, offset);
        }
        private static string Time(object input, IReadOnlyList<object?> arguments, CultureInfo culture, int offset) {
            // Format the time portion of a supported input value.
            var value = ParseDate(input, offset, false);
            return FormatPattern(value, Pattern(arguments, "time", offset), culture, false, true, offset);
        }
        private static string FormatNumber(double number, int? digits, CultureInfo culture, int offset) {
            // Apply the culture and precision selected for the transformer.
            var precision = digits ?? 3;
            var rounded = Round(number, digits);
            var format = digits.HasValue ? "#,##0." + new string('0', digits.Value) : "#,##0." + new string('#', precision);
            if (precision == 0) format = "#,##0";
            try { return rounded.ToString(format, culture); }
            catch (FormatException) { throw Error("Unsupported transformer precision", offset); }
        }
        private static double Round(double number, int? digits) {
            // Round to the requested precision using the transformer rules.
            return Math.Round(number, digits ?? 3, MidpointRounding.AwayFromZero);
        }
        private static string ApplyPercentPattern(string number, string symbol, bool negative, NumberFormatInfo numberFormat) {
            // Place the percent symbol according to the active culture.
            var pattern = negative ? numberFormat.PercentNegativePattern : numberFormat.PercentPositivePattern;
            return pattern switch {
                0 => negative ? "-" + number + "\u00A0" + symbol : number + "\u00A0" + symbol,
                1 => negative ? "-" + number + symbol : number + symbol,
                2 => negative ? "-" + symbol + number : symbol + number,
                3 => negative ? symbol + "-" + number : symbol + "\u00A0" + number,
                4 => symbol + number + "-",
                5 => number + "-" + symbol,
                6 => number + symbol + "-",
                7 => "-" + symbol + "\u00A0" + number,
                8 => number + "\u00A0" + symbol + "-",
                9 => symbol + "\u00A0" + number + "-",
                10 => symbol + "\u00A0-" + number,
                11 => number + "-\u00A0" + symbol,
                _ => throw new InvalidOperationException("Unsupported percent pattern")
            };
        }
        private static void NormalizeCurrencyPattern(CultureInfo culture, NumberFormatInfo numberFormat) {
            // normalize the .NET Turkish local-currency pattern to the normative XTemplate foreign-currency profile
            if (culture.Name.Equals("tr-TR", StringComparison.OrdinalIgnoreCase)) numberFormat.CurrencyPositivePattern = 3;
        }
        private static DateTimeOffset ParseDate(object input, int offset, bool dateAllowed) {
            // Read the supported date input while preserving UTC semantics.
            if (input is DateTime dateTime) return XTemplateValues.ToUtcDateTimeOffset(dateTime);
            if (input is DateTimeOffset dateTimeOffset) return dateTimeOffset.ToUniversalTime();
            if (input is not string text) throw Error("Date/time transformers require an ISO-8601 string or date/time value", offset);
            if (dateAllowed && Regex.IsMatch(text, "^\\d{4}-\\d{2}-\\d{2}$")) {
                if (DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)) return new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
            } else if (Regex.IsMatch(text, "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(Z|[+-]\\d{2}:\\d{2})$") && DateTimeOffset.TryParseExact(text, new[] { "yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:sszzz" }, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var value)) return value;
            throw Error("Transformer received an invalid ISO-8601 value", offset);
        }
        private static string FormatPattern(DateTimeOffset value, string pattern, CultureInfo culture, bool dateAllowed, bool timeAllowed, int offset) {
            // Expand supported date and time tokens and retain literal separators.
            var result = new System.Text.StringBuilder();
            var hasToken = false;
            // Match allowed tokens in order and copy literal separators as written.
            for (var position = 0; position < pattern.Length;) {
                var token = PatternTokens.FirstOrDefault(candidate => pattern.AsSpan(position).StartsWith(candidate, StringComparison.Ordinal));
                if (token == null) {
                    if (char.IsLetter(pattern[position])) throw Error("Transformer pattern contains an unsupported token", offset);
                    result.Append(pattern[position++]);
                    continue;
                }
                if (!dateAllowed && token is "yyyy" or "MMMM" or "MMM" or "MM" or "M" or "dd" or "d") throw Error("Transformer pattern token is not allowed", offset);
                if (!timeAllowed && token is "HH" or "H" or "mm" or "ss") throw Error("Transformer pattern token is not allowed", offset);
                result.Append(token switch {
                    "yyyy" => value.Year.ToString("D4", CultureInfo.InvariantCulture), "MMMM" => culture.DateTimeFormat.GetMonthName(value.Month), "MMM" => culture.DateTimeFormat.GetAbbreviatedMonthName(value.Month),
                    "MM" => value.Month.ToString("D2", CultureInfo.InvariantCulture), "M" => value.Month.ToString(CultureInfo.InvariantCulture), "dd" => value.Day.ToString("D2", CultureInfo.InvariantCulture), "d" => value.Day.ToString(CultureInfo.InvariantCulture),
                    "HH" => value.Hour.ToString("D2", CultureInfo.InvariantCulture), "H" => value.Hour.ToString(CultureInfo.InvariantCulture), "mm" => value.Minute.ToString("D2", CultureInfo.InvariantCulture), "ss" => value.Second.ToString("D2", CultureInfo.InvariantCulture), _ => throw Error("Transformer pattern contains an unsupported token", offset)
                });
                hasToken = true;
                position += token.Length;
            }
            if (!hasToken) throw Error("Transformer pattern must contain a token", offset);
            return result.ToString();
        }
        private static string Pattern(IReadOnlyList<object?> arguments, string name, int offset) {
            // Require a non-empty transformer argument list with a string pattern.
            RequireCount(name, arguments, 1, 1, offset);
            return arguments[0] as string ?? throw Error($"Transformer '{name}' requires a string pattern", offset);
        }
        private static bool StringPredicate(object input, IReadOnlyList<object?> arguments, string name, Func<string, string, bool> predicate, int offset) {
            // Apply a string comparison after validating both operands.
            RequireCount(name, arguments, 1, 1, offset);
            if (input is not string text) throw Error($"Transformer '{name}' requires a string input", offset);
            if (arguments[0] is not string value) throw Error($"Transformer '{name}' requires a string argument", offset);
            return predicate(text, value);
        }
        private static int Digits(object? value, int offset) {
            // Validate the precision supplied to a numeric transformer.
            if (value is not double number || number < 0 || number != Math.Truncate(number) || number > MaximumDigits) throw Error("Transformer digits must be a supported non-negative integer", offset);
            return (int)number;
        }
        private static double InputNumber(object input, string name, int offset) {
            // Require a finite number before formatting a transformer value.
            return input is double number && double.IsFinite(number) ? number : throw Error($"Transformer '{name}' requires a numeric input", offset);
        }
        private static void RequireCount(string name, IReadOnlyList<object?> values, int minimum, int maximum, int offset) {
            // Check the argument count before evaluating the transformer.
            if (values.Count < minimum || values.Count > maximum) throw Error($"Transformer '{name}' received an invalid argument count", offset);
        }
        private static CultureInfo GetCulture(string? locale, int offset) {
            // Resolve the formatting culture used by the transformer.
            if (string.IsNullOrWhiteSpace(locale)) return CultureInfo.InvariantCulture; try { return CultureInfo.GetCultureInfo(locale); } catch (CultureNotFoundException) { throw Error($"Unsupported transformer locale '{locale}'", offset); }
        }
        private static XTemplateExpressionEvaluationException Error(string message, int offset) {
            // Report the failure with the source offset that identifies the offending input.
            return new(message, offset);
        }
        [GeneratedRegex("^[A-Z]{3}$", RegexOptions.CultureInvariant)]
        private static partial Regex CurrencyCode();
    }
}
