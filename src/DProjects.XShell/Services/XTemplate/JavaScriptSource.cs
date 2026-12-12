using System.Globalization;
using System.Text;

namespace DProjects.XShell.Services.XTemplate {

    // Inspects static JavaScript definitions while preserving source locations for targeted edits.
    internal sealed class JavaScriptSource {

        // inner classes
        internal sealed class JavaScriptObject {
            private readonly JavaScriptSource _document;
            private IReadOnlyList<JavaScriptProperty>? _properties;

            public JavaScriptObject(JavaScriptSource document, int openBraceTokenIndex, int closeBraceTokenIndex) {
                _document = document;
                OpenBraceTokenIndex = openBraceTokenIndex;
                CloseBraceTokenIndex = closeBraceTokenIndex;
            }

            public int Start => _document._tokens[OpenBraceTokenIndex].Start;
            public int ContentStart => _document._tokens[OpenBraceTokenIndex].End;
            private int OpenBraceTokenIndex { get; }
            private int CloseBraceTokenIndex { get; }
            private IReadOnlyList<JavaScriptProperty> Properties => _properties ??= _document.ReadProperties(OpenBraceTokenIndex, CloseBraceTokenIndex);

            public JavaScriptProperty? FindProperty(string name) {
                // Find the property by name while retaining its location in the original JavaScript.
                return Properties.FirstOrDefault(property => property.Name == name);
            }
            public bool HasExplicitProperty(string name) {
                // Distinguish a directly declared property from a value supplied by a spread.
                return _document.HasExplicitProperty(OpenBraceTokenIndex, CloseBraceTokenIndex, name);
            }
        }

        internal sealed class JavaScriptProperty {
            private readonly JavaScriptSource _document;
            private readonly int _keyTokenIndex;
            private readonly int _separatorTokenIndex;

            public JavaScriptProperty(JavaScriptSource document, string name, int keyTokenIndex, int valueStartTokenIndex, int valueEndTokenIndex, int separatorTokenIndex) {
                _document = document;
                _keyTokenIndex = keyTokenIndex;
                _separatorTokenIndex = separatorTokenIndex;
                Name = name;
                Value = new JavaScriptValue(document, valueStartTokenIndex, valueEndTokenIndex);
            }

            public string Name { get; }
            public int KeyStart => _document._tokens[_keyTokenIndex].Start;
            public int? SeparatorEnd => _separatorTokenIndex >= 0 ? _document._tokens[_separatorTokenIndex].End : null;
            public JavaScriptValue Value { get; }
        }

        private sealed record Token(TokenKind Kind, string Text, int Start, int End) {
            public bool Is(string value) {
                // Compare the token text with the syntax expected at the current position.
                return Text == value;
            }
        }

        private static class JavaScriptLexer {
            public static List<Token> Tokenize(string source) {
                // Split JavaScript source into tokens without interpreting quoted content as syntax.
                var result = new List<Token>();
                var position = 0;
                while (position < source.Length) {
                    if (char.IsWhiteSpace(source[position])) { position++; continue; }
                    if (source[position] == '/' && position + 1 < source.Length && source[position + 1] == '/') { SkipLineComment(source, ref position); continue; }
                    if (source[position] == '/' && position + 1 < source.Length && source[position + 1] == '*') { SkipBlockComment(source, ref position); continue; }
                    var start = position;
                    if (source[position] is '\'' or '"') {
                        ScanQuotedString(source, ref position);
                        result.Add(new Token(TokenKind.String, source[start..position], start, position));
                    } else if (source[position] == '`') {
                        ScanTemplate(source, ref position);
                        result.Add(new Token(TokenKind.Template, source[start..position], start, position));
                    } else if (IsIdentifierStart(source[position])) {
                        position++;
                        while (position < source.Length && IsIdentifierPart(source[position])) position++;
                        result.Add(new Token(TokenKind.Identifier, source[start..position], start, position));
                    } else if (char.IsDigit(source[position])) {
                        position++;
                        while (position < source.Length && (char.IsLetterOrDigit(source[position]) || source[position] is '.' or '_')) position++;
                        result.Add(new Token(TokenKind.Number, source[start..position], start, position));
                    } else if (source[position] == '/' && CanStartRegex(result)) {
                        ScanRegex(source, ref position);
                        result.Add(new Token(TokenKind.Regex, source[start..position], start, position));
                    } else {
                        position++;
                        result.Add(new Token(TokenKind.Punctuation, source[start..position], start, position));
                    }
                }
                return result;
            }

            private static void SkipLineComment(string source, ref int position) {
                // Advance past the comment without consuming the next line's source.
                position += 2; while (position < source.Length && source[position] is not '\r' and not '\n') position++;
            }
            private static void SkipBlockComment(string source, ref int position) {
                // Advance past the closing comment delimiter and check for unterminated input.
                var start = position;
                var end = source.IndexOf("*/", position + 2, StringComparison.Ordinal);
                if (end < 0) throw new InvalidOperationException($"Malformed JavaScript: block comment at offset {start} is not closed.");
                position = end + 2;
            }
            private static void ScanQuotedString(string source, ref int position) {
                // Find the end of the literal while honoring escape sequences.
                var start = position;
                var quote = source[position++];
                while (position < source.Length) {
                    if (source[position] == '\\') { position += Math.Min(2, source.Length - position); continue; }
                    if (source[position++] == quote) return;
                }
                throw new InvalidOperationException($"Malformed JavaScript: string at offset {start} is not closed.");
            }
            private static void ScanTemplate(string source, ref int position) {
                // Find the end of the template literal while accounting for substitutions.
                var start = position++;
                while (position < source.Length) {
                    if (source[position] == '\\') { position += Math.Min(2, source.Length - position); continue; }
                    if (source[position] == '$' && position + 1 < source.Length && source[position + 1] == '{') {
                        position += 2;
                        ScanTemplateExpression(source, ref position, start);
                        continue;
                    }
                    if (source[position++] == '`') return;
                }
                throw new InvalidOperationException($"Malformed JavaScript: template literal at offset {start} is not closed.");
            }
            private static void ScanTemplateExpression(string source, ref int position, int templateStart) {
                // Skip the embedded expression before continuing the template literal.
                var depth = 1;
                var canStartRegex = true;
                while (position < source.Length) {
                    if (char.IsWhiteSpace(source[position])) { position++; continue; }
                    if (source[position] == '/' && position + 1 < source.Length && source[position + 1] == '/') { SkipLineComment(source, ref position); continue; }
                    if (source[position] == '/' && position + 1 < source.Length && source[position + 1] == '*') { SkipBlockComment(source, ref position); continue; }
                    if (source[position] is '\'' or '"') { ScanQuotedString(source, ref position); canStartRegex = false; continue; }
                    if (source[position] == '`') { ScanTemplate(source, ref position); canStartRegex = false; continue; }
                    if (source[position] == '/' && canStartRegex) { ScanRegex(source, ref position); canStartRegex = false; continue; }
                    if (source[position] == '{') { depth++; position++; canStartRegex = true; continue; }
                    if (source[position] == '}') {
                        position++;
                        if (--depth == 0) return;
                        canStartRegex = false;
                        continue;
                    }
                    if (IsIdentifierStart(source[position])) {
                        var identifierStart = position++;
                        while (position < source.Length && IsIdentifierPart(source[position])) position++;
                        var identifier = source[identifierStart..position];
                        canStartRegex = identifier is "return" or "case" or "throw" or "typeof" or "void" or "delete" or "new" or "in" or "of";
                        continue;
                    }
                    if (char.IsDigit(source[position])) {
                        position++;
                        while (position < source.Length && (char.IsLetterOrDigit(source[position]) || source[position] is '.' or '_')) position++;
                        canStartRegex = false;
                        continue;
                    }
                    canStartRegex = source[position] is '(' or '[' or ',' or ':' or ';' or '=' or '!' or '?' or '+' or '-' or '*' or '%' or '&' or '|' or '^' or '~' or '<' or '>';
                    position++;
                }
                throw new InvalidOperationException($"Malformed JavaScript: template substitution in literal at offset {templateStart} is not closed.");
            }
            private static void ScanRegex(string source, ref int position) {
                // Find the regex terminator without treating escaped or bracketed delimiters as the end.
                var start = position++;
                var characterClass = false;
                while (position < source.Length) {
                    var character = source[position++];
                    if (character == '\\') { if (position < source.Length) position++; continue; }
                    if (character == '[') characterClass = true;
                    else if (character == ']') characterClass = false;
                    else if (character == '/' && !characterClass) { while (position < source.Length && char.IsLetter(source[position])) position++; return; }
                    else if (character is '\r' or '\n') break;
                }
                throw new InvalidOperationException($"Malformed JavaScript: regular expression at offset {start} is not closed.");
            }
            private static bool CanStartRegex(IReadOnlyList<Token> tokens) {
                // Decide whether a slash can begin a regular expression in the current token context.
                if (tokens.Count == 0) return true;
                var previous = tokens[^1].Text;
                if (previous is "+" or "-" && tokens.Count > 1 && tokens[^2].Text == previous && tokens[^2].End == tokens[^1].Start) return false;
                return previous is "(" or "[" or "{" or "," or ":" or ";" or "=" or "!" or "?" or
                    "+" or "-" or "*" or "%" or "&" or "|" or "^" or "~" or "<" or ">" ||
                    previous is "return" or "case" or "throw" or "typeof" or "void" or "delete" or "new" or "in" or "of";
            }
            private static bool IsIdentifierStart(char character) {
                // Check whether this character may start an identifier.
                return char.IsLetter(character) || character is '_' or '$';
            }
            private static bool IsIdentifierPart(char character) {
                // Check whether this character may continue an identifier.
                return char.IsLetterOrDigit(character) || character is '_' or '$';
            }
        }

        // fields
        private readonly IReadOnlyList<Token> _tokens;

        // ctor
        private JavaScriptSource(string source, IReadOnlyList<Token> tokens) {
            Source = source;
            _tokens = tokens;
        }

        // props
        public string Source { get; }

        // methods
        public static JavaScriptSource Parse(string source) {
            // Tokenize the source so later lookups can distinguish syntax from literal text.
            ArgumentNullException.ThrowIfNull(source);
            return new JavaScriptSource(source, JavaScriptLexer.Tokenize(source));
        }
        public static string EncodeStaticTemplateLiteral(string value) {
            // Escape source text so it remains literal inside a JavaScript template string.
            ArgumentNullException.ThrowIfNull(value);
            var result = new StringBuilder(value.Length + 2).Append('`');
            for (var index = 0; index < value.Length; index++) {
                if (value[index] == '\\') result.Append("\\\\");
                else if (value[index] == '`') result.Append("\\`");
                else if (value[index] == '$' && index + 1 < value.Length && value[index + 1] == '{') {
                    result.Append("\\${");
                    index++;
                } else result.Append(value[index]);
            }
            return result.Append('`').ToString();
        }
        public JavaScriptObject? FindDefaultExportObject() {
            // Find the default export only when its value is an object literal.
            var exportIndex = FindDefaultExportIndex();
            if (exportIndex < 0 || exportIndex + 2 >= _tokens.Count || !_tokens[exportIndex + 2].Is("{")) return null;
            return ReadObject(exportIndex + 2, "exported component object");
        }
        public JavaScriptObject RequireDefaultExportObject(string missingMessage, string nonObjectMessage) {
            // Require an object literal as the module's default export.
            var exportIndex = FindDefaultExportIndex();
            if (exportIndex < 0) throw new InvalidOperationException(missingMessage);
            if (exportIndex + 2 >= _tokens.Count || !_tokens[exportIndex + 2].Is("{")) throw new InvalidOperationException(nonObjectMessage);
            return ReadObject(exportIndex + 2, "exported component object");
        }
        public string GetLineIndentation(int offset) {
            // Reuse the indentation at the source offset when inserting generated text.
            var lineStart = Source.LastIndexOf('\n', Math.Max(0, offset - 1));
            lineStart = lineStart < 0 ? 0 : lineStart + 1;
            var position = lineStart;
            while (position < offset && Source[position] is ' ' or '\t') position++;
            return Source[lineStart..position];
        }

        // methods private
        private int FindDefaultExportIndex() {
            // Locate the default export using tokens so comments and strings are ignored.
            for (var index = 0; index + 1 < _tokens.Count; index++) {
                if (_tokens[index].Is("export") && _tokens[index + 1].Is("default")) return index;
            }
            return -1;
        }
        private JavaScriptObject ReadObject(int openBraceIndex, string description) {
            // Track the token range of the object literal.
            var closeBraceIndex = FindMatchingToken(openBraceIndex, "{", "}");
            if (closeBraceIndex < 0) throw new InvalidOperationException($"Malformed JavaScript: {description} at offset {_tokens[openBraceIndex].Start} is not closed.");
            return new JavaScriptObject(this, openBraceIndex, closeBraceIndex);
        }
        private int FindMatchingToken(int openIndex, string open, string close) {
            // Match the closing token while accounting for nested delimiters.
            var depth = 0;
            for (var index = openIndex; index < _tokens.Count; index++) {
                if (_tokens[index].Is(open)) depth++;
                else if (_tokens[index].Is(close) && --depth == 0) return index;
            }
            return -1;
        }
        private IReadOnlyList<JavaScriptProperty> ReadProperties(int openBraceIndex, int closeBraceIndex) {
            // Index the properties with their source spans for later reads and edits.
            var result = new List<JavaScriptProperty>();
            var index = openBraceIndex + 1;
            while (index < closeBraceIndex) {
                if (_tokens[index].Is(",")) { index++; continue; }
                var keyIndex = index;
                var name = GetPropertyName(_tokens[keyIndex]);
                if (name == null || keyIndex + 1 >= closeBraceIndex || !_tokens[keyIndex + 1].Is(":")) {
                    index = SkipProperty(index, closeBraceIndex) + 1;
                    continue;
                }
                var valueStart = keyIndex + 2;
                if (valueStart >= closeBraceIndex) throw new InvalidOperationException($"Malformed JavaScript: property '{name}' has no value.");
                var separator = FindPropertySeparator(valueStart, closeBraceIndex);
                var valueEnd = (separator >= 0 ? separator : closeBraceIndex) - 1;
                if (valueEnd < valueStart) throw new InvalidOperationException($"Malformed JavaScript: property '{name}' has no value.");
                result.Add(new JavaScriptProperty(this, name, keyIndex, valueStart, valueEnd, separator));
                index = separator >= 0 ? separator + 1 : closeBraceIndex;
            }
            return result;
        }
        private bool HasExplicitProperty(int openBraceIndex, int closeBraceIndex, string propertyName) {
            // Distinguish a directly declared property from a value supplied by a spread.
            var index = openBraceIndex + 1;
            while (index < closeBraceIndex) {
                if (_tokens[index].Is(",")) { index++; continue; }
                var separator = FindPropertySeparator(index, closeBraceIndex);
                var end = separator >= 0 ? separator : closeBraceIndex;
                if (GetExplicitPropertyName(index, end) == propertyName) return true;
                index = separator >= 0 ? separator + 1 : closeBraceIndex;
            }
            return false;
        }
        private string? GetExplicitPropertyName(int start, int end) {
            // Read names that are known from the declaration itself.
            if (start >= end) return null;
            if (_tokens[start].Is("get") || _tokens[start].Is("set") || _tokens[start].Is("async")) start++;
            if (start < end && _tokens[start].Is("*")) start++;
            if (start >= end) return null;
            if (_tokens[start].Is("[") && start + 2 < end && _tokens[start + 2].Is("]") && _tokens[start + 1].Kind == TokenKind.String) {
                return DecodeQuotedString(_tokens[start + 1].Text, _tokens[start + 1].Start);
            }
            return GetPropertyName(_tokens[start]);
        }
        private int SkipProperty(int start, int closeBraceIndex) {
            // Advance over the complete property value without stopping inside nested syntax.
            var separator = FindPropertySeparator(start, closeBraceIndex);
            return separator >= 0 ? separator : closeBraceIndex - 1;
        }
        private int FindPropertySeparator(int start, int closeBraceIndex) {
            // Locate the separator at the current object nesting level.
            var braces = 0;
            var brackets = 0;
            var parentheses = 0;
            for (var index = start; index < closeBraceIndex; index++) {
                if (_tokens[index].Is("{")) braces++;
                else if (_tokens[index].Is("}")) braces--;
                else if (_tokens[index].Is("[")) brackets++;
                else if (_tokens[index].Is("]")) brackets--;
                else if (_tokens[index].Is("(")) parentheses++;
                else if (_tokens[index].Is(")")) parentheses--;
                else if (_tokens[index].Is(",") && braces == 0 && brackets == 0 && parentheses == 0) return index;
                if (braces < 0 || brackets < 0 || parentheses < 0) throw new InvalidOperationException($"Malformed JavaScript structure near offset {_tokens[index].Start}.");
            }
            if (braces != 0 || brackets != 0 || parentheses != 0) throw new InvalidOperationException("Malformed JavaScript structure in exported object.");
            return -1;
        }
        private string? GetPropertyName(Token token) {
            // Decode the property key from its token.
            if (token.Kind == TokenKind.Identifier) return token.Text;
            if (token.Kind == TokenKind.String) return DecodeQuotedString(token.Text, token.Start);
            return null;
        }
        private JavaScriptObject? AsObject(int valueStartTokenIndex, int valueEndTokenIndex) {
            // Read the value as an object when its token range is an object literal.
            if (!_tokens[valueStartTokenIndex].Is("{")) return null;
            var closeBraceIndex = FindMatchingToken(valueStartTokenIndex, "{", "}");
            return closeBraceIndex == valueEndTokenIndex ? new JavaScriptObject(this, valueStartTokenIndex, closeBraceIndex) : null;
        }
        private string? GetStaticString(int valueStartTokenIndex, int valueEndTokenIndex) {
            // Decode a string only when it can be read without evaluating JavaScript.
            if (valueStartTokenIndex != valueEndTokenIndex) return null;
            var token = _tokens[valueStartTokenIndex];
            if (token.Kind == TokenKind.Template && HasTemplateSubstitution(token.Text)) return null;
            if (token.Kind is not TokenKind.String and not TokenKind.Template) return null;
            return DecodeQuotedString(token.Text, token.Start);
        }
        private IReadOnlyList<string>? GetStaticStringArray(int valueStartTokenIndex, int valueEndTokenIndex) {
            // Accept only a complete array literal containing static quoted strings and optional trailing commas.
            if (!_tokens[valueStartTokenIndex].Is("[") || !_tokens[valueEndTokenIndex].Is("]") ||
                FindMatchingToken(valueStartTokenIndex, "[", "]") != valueEndTokenIndex) return null;
            var result = new List<string>();
            var index = valueStartTokenIndex + 1;
            while (index < valueEndTokenIndex) {
                var token = _tokens[index];
                if (token.Is(",")) return null;
                if (token.Kind == TokenKind.Template && HasTemplateSubstitution(token.Text)) return null;
                if (token.Kind is not TokenKind.String and not TokenKind.Template) return null;
                result.Add(DecodeQuotedString(token.Text, token.Start));
                index++;
                if (index == valueEndTokenIndex) break;
                if (!_tokens[index].Is(",")) return null;
                index++;
            }
            return result;
        }
        private static bool HasTemplateSubstitution(string literal) {
            // Check whether reading the template literal would require evaluating JavaScript.
            for (var index = 1; index < literal.Length - 1; index++) {
                if (literal[index] == '\\') {
                    index++;
                } else if (literal[index] == '$' && index + 1 < literal.Length - 1 && literal[index + 1] == '{') {
                    return true;
                }
            }
            return false;
        }
        private static string DecodeQuotedString(string literal, int sourceOffset) {
            // Decode supported JavaScript escapes while retaining the source offset on errors.
            var result = new StringBuilder(literal.Length - 2);
            for (var index = 1; index < literal.Length - 1; index++) {
                var character = literal[index];
                if (character != '\\') { result.Append(character); continue; }
                if (++index >= literal.Length - 1) throw new InvalidOperationException($"Invalid escape sequence in JavaScript string at offset {sourceOffset + index}.");
                character = literal[index];
                if (character == '\r' || character == '\n') {
                    if (character == '\r' && index + 1 < literal.Length - 1 && literal[index + 1] == '\n') index++;
                    continue;
                }
                if (character == 'x') {
                    result.Append((char)DecodeHexEscape(literal, ref index, 2, sourceOffset));
                } else if (character == 'u' && index + 1 < literal.Length - 1 && literal[index + 1] == '{') {
                    var end = literal.IndexOf('}', index + 2);
                    if (end < 0 || end >= literal.Length - 1) throw new InvalidOperationException($"Incomplete Unicode escape in JavaScript string at offset {sourceOffset + index}.");
                    var hex = literal[(index + 2)..end];
                    if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var value) || value > 0x10FFFF) {
                        throw new InvalidOperationException($"Invalid Unicode escape in JavaScript string at offset {sourceOffset + index}.");
                    }
                    result.Append(char.ConvertFromUtf32(value));
                    index = end;
                } else if (character == 'u') {
                    result.Append((char)DecodeHexEscape(literal, ref index, 4, sourceOffset));
                } else {
                    result.Append(character switch { 'b' => '\b', 'f' => '\f', 'n' => '\n', 'r' => '\r', 't' => '\t', 'v' => '\v', '0' => '\0', _ => character });
                }
            }
            return result.ToString();
        }
        private static int DecodeHexEscape(string literal, ref int index, int digits, int sourceOffset) {
            // Read the required hex digits and reject malformed escapes.
            if (index + digits >= literal.Length - 1) throw new InvalidOperationException($"Incomplete escape sequence in JavaScript string at offset {sourceOffset + index}.");
            var hex = literal.Substring(index + 1, digits);
            if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var value)) {
                throw new InvalidOperationException($"Invalid escape sequence in JavaScript string at offset {sourceOffset + index}.");
            }
            index += digits;
            return value;
        }

        internal readonly struct JavaScriptValue {

            // fields
            private readonly JavaScriptSource _document;
            private readonly int _startTokenIndex;
            private readonly int _endTokenIndex;

            // ctor
            public JavaScriptValue(JavaScriptSource document, int startTokenIndex, int endTokenIndex) {
                _document = document;
                _startTokenIndex = startTokenIndex;
                _endTokenIndex = endTokenIndex;
            }

            // props
            public int Start => _document._tokens[_startTokenIndex].Start;
            public int End => _document._tokens[_endTokenIndex].End;
            public string Text => _document.Source[Start..End];
            public bool IsTemplateLiteral => _startTokenIndex == _endTokenIndex && _document._tokens[_startTokenIndex].Kind == TokenKind.Template;

            // methods
            public JavaScriptObject? AsObject() {
                // Read the value as an object when its token range is an object literal.
                return _document.AsObject(_startTokenIndex, _endTokenIndex);
            }
            public string? GetStaticString() {
                // Decode a string only when it can be read without evaluating JavaScript.
                return _document.GetStaticString(_startTokenIndex, _endTokenIndex);
            }
            public IReadOnlyList<string>? GetStaticStringArray() {
                // Read an array only when all entries are static strings.
                return _document.GetStaticStringArray(_startTokenIndex, _endTokenIndex);
            }
        }
        private enum TokenKind { Identifier, String, Template, Punctuation, Number, Regex }
    }
}
