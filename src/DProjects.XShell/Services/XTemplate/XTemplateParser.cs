using System.Net;

namespace DProjects.XShell.Services.XTemplate {

    internal sealed record XTemplateParserOptions {

        // props
        public bool AllowStyleElements { get; init; } = false;
        public bool AllowScriptElements { get; init; } = false;
    }

    // Parses authored markup and directives into the model used by the server renderer.
    internal sealed class XTemplateParser {

        // inner classes
        private sealed record RawAttribute(string Name, string Value, bool HasValue, int Offset);
        private sealed class MutableElement(string name, int offset, List<RawAttribute> attributes) {
            public string Name { get; } = name;
            public int Offset { get; } = offset;
            public List<RawAttribute> Attributes { get; } = attributes;
            public List<object> Children { get; } = new();
            public int ContentStart { get; init; }
            public int ContentEnd { get; set; }
        }

        // fields
        private static readonly HashSet<string> VoidElements = new(StringComparer.OrdinalIgnoreCase) { "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr" };
        private const string KeyFieldWhitespace = "\t\n\v\f\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF";
        private readonly string _source;
        private readonly XTemplateParserOptions _options;
        private int _position;

        // ctor
        public XTemplateParser(string source, XTemplateParserOptions? options = null) {
            _source = source ?? throw new ArgumentNullException(nameof(source));
            _options = options ?? new XTemplateParserOptions();
        }

        // methods
        public XTemplateElementNode Parse() {
            // Read the template into nodes while retaining offsets for diagnostics.
            var root = new MutableElement("#root", 0, new());
            var stack = new Stack<MutableElement>();
            stack.Push(root);
            while (_position < _source.Length) {
                if (_source.AsSpan(_position).StartsWith("<!--", StringComparison.Ordinal)) ParseComment(stack.Peek());
                else if (_source[_position] == '<' && _position + 1 < _source.Length && _source[_position + 1] == '/') ParseClosingTag(stack);
                else if (_source[_position] == '<' && _position + 1 < _source.Length && IsTagNameStart(_source[_position + 1])) ParseElement(stack);
                else ParseText(stack.Peek());
            }
            if (stack.Count != 1) throw Error($"Element <{stack.Peek().Name}> is not closed", stack.Peek().Offset);
            return Freeze(root);
        }
        internal static string[]? ParseKeyFields(string value) {
            // Use the same whitespace as JavaScript trim() when validating decoded key fields.
            var fields = value.Split(',').Select(field => field.AsSpan().Trim(KeyFieldWhitespace).ToString()).ToArray();
            return fields.All(IsIdentifier) ? fields : null;
        }

        // methods private
        private void ParseComment(MutableElement parent) {
            // Consume the HTML comment as its own template node.
            var offset = _position;
            var end = _source.IndexOf("-->", _position + 4, StringComparison.Ordinal);
            if (end < 0) throw Error("Comment is not closed", offset);
            parent.Children.Add(new XTemplateCommentNode(_source[(_position + 4)..end], offset));
            _position = end + 3;
        }
        private void ParseClosingTag(Stack<MutableElement> stack) {
            // Match the closing tag with the currently open element.
            var offset = _position;
            _position += 2;
            SkipWhitespace();
            var name = ReadName().ToLowerInvariant();
            SkipWhitespace();
            if (_position >= _source.Length || _source[_position] != '>') throw Error("Malformed closing tag", offset);
            _position++;
            if (stack.Count == 1 || stack.Peek().Name != name) throw Error($"Unexpected closing tag </{name}>", offset);
            stack.Peek().ContentEnd = offset;
            stack.Pop();
        }
        private void ParseElement(Stack<MutableElement> stack) {
            // Read an opening tag and attach the element at the current position in the tree.
            var offset = _position++;
            var name = ReadName().ToLowerInvariant();
            EnsureElementAllowed(name, offset);
            var attributes = new List<RawAttribute>();
            var selfClosing = false;
            while (_position < _source.Length) {
                SkipWhitespace();
                if (_position >= _source.Length) break;
                if (_source[_position] == '>') { _position++; break; }
                if (_source[_position] == '/' && _position + 1 < _source.Length && _source[_position + 1] == '>') { _position += 2; selfClosing = true; break; }
                var attributeOffset = _position;
                var attributeName = ReadAttributeName();
                if (attributeName.Length == 0) throw Error("Malformed attribute", attributeOffset);
                if (attributes.Any(attribute => string.Equals(attribute.Name, attributeName, StringComparison.OrdinalIgnoreCase))) throw Error($"Duplicate attribute '{attributeName}'", attributeOffset);
                SkipWhitespace();
                var hasValue = _position < _source.Length && _source[_position] == '=';
                var value = string.Empty;
                if (hasValue) { _position++; SkipWhitespace(); value = WebUtility.HtmlDecode(ReadAttributeValue()); }
                attributes.Add(new(attributeName, value, hasValue, attributeOffset));
            }
            var element = new MutableElement(name, offset, attributes) { ContentStart = _position };
            stack.Peek().Children.Add(element);
            // Script and style content bypasses markup parsing and must have an explicit closing tag.
            if (selfClosing && name is "script" or "style") throw Error($"Element <{name}> cannot be self-closing in an XTemplate.", offset);
            if (selfClosing || VoidElements.Contains(name)) return;
            if (name is "script" or "style") {
                ParseRawTextElement(element, name);
                return;
            }
            stack.Push(element);
        }
        private void EnsureElementAllowed(string name, int offset) {
            // Apply the parser options before accepting an executable or styled element.
            if (name == "style" && !_options.AllowStyleElements) throw Error("Element <style> is not allowed in an XTemplate.", offset);
            if (name == "script" && !_options.AllowScriptElements) throw Error("Element <script> is not allowed in an XTemplate.", offset);
        }
        private void ParseRawTextElement(MutableElement element, string name) {
            // Treat script or style contents as raw text until the closing tag.
            var closingTagOffset = FindRawTextClosingTag(name, _position);
            if (closingTagOffset < 0) throw Error($"Element <{name}> is not closed", element.Offset);
            element.Children.Add(new XTemplateRawTextNode(_source[_position..closingTagOffset], _position));
            element.ContentEnd = closingTagOffset;
            _position = closingTagOffset + 2 + name.Length;
            SkipWhitespace();
            _position++;
        }
        private int FindRawTextClosingTag(string name, int start) {
            // Locate the matching end tag without interpreting raw content as markup.
            var position = start;
            while (position < _source.Length) {
                position = _source.IndexOf("</", position, StringComparison.Ordinal);
                if (position < 0) return -1;
                var nameStart = position + 2;
                if (nameStart + name.Length <= _source.Length && _source.AsSpan(nameStart, name.Length).Equals(name, StringComparison.OrdinalIgnoreCase)) {
                    var end = nameStart + name.Length;
                    while (end < _source.Length && char.IsWhiteSpace(_source[end])) end++;
                    if (end < _source.Length && _source[end] == '>') return position;
                }
                position += 2;
            }
            return -1;
        }
        private void ParseText(MutableElement parent) {
            // Decode the markup text and split it into literal and expression nodes.
            var offset = _position;
            var end = FindNextMarkupStart();
            AddInterpolatedText(parent.Children, WebUtility.HtmlDecode(_source[_position..end]), offset);
            _position = end;
        }
        private int FindNextMarkupStart() {
            // Scan text until the next point that starts recognized markup.
            var position = _position;
            while (position < _source.Length) {
                position = _source.IndexOf('<', position);
                if (position < 0) return _source.Length;
                if (_source.AsSpan(position).StartsWith("<!--", StringComparison.Ordinal) || position + 1 < _source.Length && (_source[position + 1] == '/' || IsTagNameStart(_source[position + 1]))) return position;
                position++;
            }
            return _source.Length;
        }
        private XTemplateElementNode Freeze(MutableElement element) {
            // Convert the mutable parser node into the renderer's template representation.
            var preAttribute = element.Attributes.FirstOrDefault(attribute => string.Equals(attribute.Name, "x-pre", StringComparison.OrdinalIgnoreCase));
            if (preAttribute != null && preAttribute.HasValue && !string.IsNullOrEmpty(preAttribute.Value)) throw Error("Directive 'x-pre' cannot have a value", preAttribute.Offset);
            List<XTemplateNode> children;
            if (preAttribute == null) children = element.Children.Select(child => child is MutableElement childElement ? (XTemplateNode)Freeze(childElement) : (XTemplateNode)child).ToList();
            else {
                // preserve raw markup while carrying structural facts needed by the renderer
                var containsStyleAttributes = element.Children.OfType<MutableElement>().Any(ContainsStyleAttribute);
                children = new() { new XTemplateRawHtmlNode(_source[element.ContentStart..element.ContentEnd], containsStyleAttributes, element.ContentStart) };
            }
            var attributes = new List<XTemplateElementAttribute>();
            XTemplateExpression? condition = null;
            XTemplateExpression? elseIf = null;
            XTemplateExpression? text = null;
            XTemplateExpression? html = null;
            XTemplateExpression? model = null;
            XTemplateExpression? elementName = null;
            XTemplateExpression? childrenExpression = null;
            XTemplateForDefinition? loop = null;
            XTemplateRecursiveDefinition? recursive = null;
            string? recursiveWrapper = null;
            var isElse = false;
            foreach (var attribute in element.Attributes) {
                var directive = attribute.Name;
                if (string.Equals(directive, "x-if", StringComparison.OrdinalIgnoreCase)) condition = ParseExpression(attribute, "x-if");
                else if (string.Equals(directive, "x-elseif", StringComparison.OrdinalIgnoreCase)) elseIf = ParseExpression(attribute, "x-elseif");
                else if (string.Equals(directive, "x-else", StringComparison.OrdinalIgnoreCase)) { if (attribute.HasValue && !string.IsNullOrEmpty(attribute.Value)) throw Error("Directive 'x-else' cannot have a value", attribute.Offset); isElse = true; }
                else if (string.Equals(directive, "x-for", StringComparison.OrdinalIgnoreCase)) loop = ParseFor(attribute);
                else if (string.Equals(directive, "x-recursive", StringComparison.OrdinalIgnoreCase)) recursive = ParseRecursive(attribute);
                else if (string.Equals(directive, "x-recursive-wrapper", StringComparison.OrdinalIgnoreCase)) { if (!attribute.HasValue || !IsTagName(attribute.Value)) throw Error("x-recursive-wrapper requires a tag name", attribute.Offset); recursiveWrapper = attribute.Value.ToLowerInvariant(); }
                else if (string.Equals(directive, "x-text", StringComparison.OrdinalIgnoreCase)) text = ParseExpression(attribute, "x-text");
                else if (string.Equals(directive, "x-html", StringComparison.OrdinalIgnoreCase)) html = ParseExpression(attribute, "x-html");
                else if (string.Equals(directive, "x-children", StringComparison.OrdinalIgnoreCase)) childrenExpression = ParseExpression(attribute, "x-children");
                else if (string.Equals(directive, "x-model", StringComparison.OrdinalIgnoreCase) || string.Equals(directive, "x-model.input", StringComparison.OrdinalIgnoreCase)) {
                    if (model != null) throw Error("An element cannot contain more than one model directive", attribute.Offset);
                    model = ParseExpression(attribute, directive);
                    if (!XTemplateExpressions.IsAssignable(model)) throw Error($"{directive} requires an assignable expression", attribute.Offset);
                }
                else if (string.Equals(directive, "x-is", StringComparison.OrdinalIgnoreCase)) elementName = ParseExpression(attribute, "x-is");
                else if (string.Equals(directive, "x-pre", StringComparison.OrdinalIgnoreCase)) { }
                else if (string.Equals(directive, "x-attr", StringComparison.OrdinalIgnoreCase)) attributes.Add(new XTemplateAttributeSpread(ParseExpression(attribute, "x-attr"), attribute.Offset));
                else if (directive.StartsWith("x-attr:[", StringComparison.OrdinalIgnoreCase) && directive.EndsWith(']')) {
                    var nameSource = directive[8..^1];
                    if (string.IsNullOrWhiteSpace(nameSource)) throw Error("Dynamic attribute name expression is empty", attribute.Offset);
                    attributes.Add(new XTemplateDynamicAttribute(ParseExpressionSource(nameSource, attribute.Offset), ParseExpression(attribute, "x-attr"), attribute.Offset));
                } else if (directive.StartsWith("x-attr:", StringComparison.OrdinalIgnoreCase)) {
                    var name = directive[7..];
                    if (!IsValidAttributeName(name)) throw Error($"Invalid attribute name '{name}'", attribute.Offset);
                    attributes.Add(new XTemplateBoundAttribute(name, ParseExpression(attribute, "x-attr"), attribute.Offset));
                } else if (string.Equals(directive, "x-style", StringComparison.OrdinalIgnoreCase)) {
                    attributes.Add(new XTemplateStyleSpread(ParseExpression(attribute, "x-style"), attribute.Offset));
                } else if (directive.StartsWith("x-style:", StringComparison.OrdinalIgnoreCase)) {
                    var name = directive[8..];
                    if (!XTemplateStyleNames.IsValid(name)) throw Error($"Invalid style property name '{name}'", attribute.Offset);
                    attributes.Add(new XTemplateStyleAttribute(XTemplateStyleNames.Normalize(name), ParseExpression(attribute, "x-style"), attribute.Offset));
                } else if (directive.StartsWith("x-class:", StringComparison.OrdinalIgnoreCase)) {
                    var name = directive[8..];
                    if (string.IsNullOrWhiteSpace(name) || name.Any(char.IsWhiteSpace)) throw Error("x-class requires a class name", attribute.Offset);
                    attributes.Add(new XTemplateClassAttribute(name, ParseExpression(attribute, "x-class"), attribute.Offset));
                } else if (string.Equals(directive, "x-show", StringComparison.OrdinalIgnoreCase)) attributes.Add(new XTemplateShowAttribute(ParseExpression(attribute, "x-show"), attribute.Offset));
                else if (string.Equals(directive, "x-key", StringComparison.OrdinalIgnoreCase)) { if (!attribute.HasValue || ParseKeyFields(attribute.Value) == null) throw Error("Directive 'x-key' requires a comma-separated list of XTemplate member names", attribute.Offset); }
                else if (directive.StartsWith("x-on:", StringComparison.OrdinalIgnoreCase)) ValidateEvent(attribute);
                else if (string.Equals(directive, "x-prop", StringComparison.OrdinalIgnoreCase)) ParseExpression(attribute, "x-prop");
                else if (directive.StartsWith("x-prop:[", StringComparison.OrdinalIgnoreCase) && directive.EndsWith(']')) { var source = directive[8..^1]; if (string.IsNullOrWhiteSpace(source)) throw Error("Dynamic property name expression is empty", attribute.Offset); ParseExpressionSource(source, attribute.Offset); ParseExpression(attribute, "x-prop"); }
                else if (directive.StartsWith("x-prop:", StringComparison.OrdinalIgnoreCase)) { if (!IsValidAttributeName(directive[7..])) throw Error("Invalid property name", attribute.Offset); ParseExpression(attribute, "x-prop"); }
                else if (string.Equals(directive, "x-once", StringComparison.OrdinalIgnoreCase)) { if (attribute.HasValue && !string.IsNullOrEmpty(attribute.Value)) throw Error("Directive 'x-once' cannot have a value", attribute.Offset); }
                else if (directive.StartsWith("x-", StringComparison.OrdinalIgnoreCase)) throw Error($"Unsupported XTemplate directive '{directive}'", attribute.Offset);
                else attributes.Add(new XTemplateStaticAttribute(directive, attribute.Value, attribute.HasValue, attribute.Offset));
            }
            var structuralCount = (condition != null ? 1 : 0) + (elseIf != null ? 1 : 0) + (isElse ? 1 : 0) + (loop != null ? 1 : 0) + (recursive != null ? 1 : 0);
            if (structuralCount > 1) throw Error("An element cannot contain more than one structural directive", element.Offset);
            if (text != null && children.Count > 0) throw Error("Directive 'x-text' requires an empty element", element.Offset);
            if (html != null && children.Count > 0) throw Error("Directive 'x-html' requires an empty element", element.Offset);
            if (text != null && html != null) throw Error("An element cannot combine x-text and x-html", element.Offset);
            if (childrenExpression != null && element.Children.Count > 0) throw Error("Directive 'x-children' requires an empty element", element.Offset);
            if (recursiveWrapper != null && recursive == null) throw Error("Directive 'x-recursive-wrapper' requires x-recursive", element.Offset);
            if (recursive != null) recursive = recursive with { WrapperName = recursiveWrapper };
            if (element.Attributes.Any(attribute => string.Equals(attribute.Name, "x-key", StringComparison.OrdinalIgnoreCase)) && loop == null && recursive == null) throw Error("Directive 'x-key' requires x-for or x-recursive", element.Offset);
            if (elementName != null && XTemplateElementNames.IsVoid(element.Name)) throw Error($"Directive 'x-is' is not supported on void element <{element.Name}>", element.Offset);
            if (elementName != null && element.Name is "script" or "style") throw Error($"Directive 'x-is' is not supported on prohibited element <{element.Name}>", element.Offset);
            if (model != null && element.Name == "select" && element.Attributes.Any(attribute => string.Equals(attribute.Name, "multiple", StringComparison.OrdinalIgnoreCase))) throw Error("x-model on select[multiple] is not supported", element.Offset);
            return new(element.Name, attributes, children, element.Offset, condition, elseIf, isElse, loop, recursive, text, html, model, childrenExpression, elementName);
        }
        private XTemplateForDefinition ParseFor(RawAttribute attribute) {
            // Parse the iteration binding and collection expression.
            if (!attribute.HasValue) throw Error("x-for requires a value", attribute.Offset);
            var separator = attribute.Value.IndexOf(" in ", StringComparison.Ordinal);
            if (separator <= 0 || attribute.Value.IndexOf(" in ", separator + 4, StringComparison.Ordinal) >= 0) throw Error("x-for requires 'item in expression' or '(item,index) in expression'", attribute.Offset);
            var variables = attribute.Value[..separator].Trim();
            var collection = attribute.Value[(separator + 4)..].Trim();
            var names = variables.StartsWith('(') && variables.EndsWith(')') ? variables[1..^1].Split(',').Select(name => name.Trim()).ToArray() : new[] { variables };
            if (names.Length is < 1 or > 2 || names.Any(name => !IsIdentifier(name)) || collection.Length == 0) throw Error("Invalid x-for variables or collection", attribute.Offset);
            return new(names[0], names.Length == 2 ? names[1] : "index", ParseExpressionSource(collection, attribute.Offset), attribute.Offset);
        }
        private XTemplateRecursiveDefinition ParseRecursive(RawAttribute attribute) {
            // Parse the recursive binding and its descendant collection.
            if (!attribute.HasValue) throw Error("x-recursive requires a value", attribute.Offset);
            var separator = attribute.Value.IndexOf(" in ", StringComparison.Ordinal);
            if (separator <= 0 || attribute.Value.IndexOf(" in ", separator + 4, StringComparison.Ordinal) >= 0) throw Error("x-recursive requires 'item in expression' or '(item,index,indexAbsolute,indent) in expression'", attribute.Offset);
            var variables = attribute.Value[..separator].Trim();
            var collection = attribute.Value[(separator + 4)..].Trim();
            var names = variables.StartsWith('(') && variables.EndsWith(')') ? variables[1..^1].Split(',').Select(name => name.Trim()).ToArray() : new[] { variables };
            if (names.Length is < 1 or > 4 || names.Any(name => !IsIdentifier(name)) || collection.Length == 0) throw Error("Invalid x-recursive variables or collection", attribute.Offset);
            if (names.Distinct(StringComparer.Ordinal).Count() != names.Length) throw Error("x-recursive variable names must be unique", attribute.Offset);
            if (names.Length < 4 && names.Contains("indent", StringComparer.Ordinal)) throw Error("x-recursive variable 'indent' must be declared in the fourth tuple position", attribute.Offset);
            var item = names[0];
            return new(item, names.Length > 1 ? names[1] : "index", names.Length > 2 ? names[2] : "indexAbsolute", names.Length > 3 ? names[3] : "indent", ParseExpressionSource(collection, attribute.Offset), new MemberAccessExpression(new IdentifierExpression(item, attribute.Offset), "children", attribute.Offset), null, attribute.Offset);
        }
        private void ValidateEvent(RawAttribute attribute) {
            // Check the event directive before accepting its binding.
            var eventName = attribute.Name[5..];
            if (string.IsNullOrWhiteSpace(eventName) || eventName.Split('.').Any(part => !IsIdentifier(part))) throw Error("Invalid x-on event name or modifier", attribute.Offset);
            if (!attribute.HasValue || string.IsNullOrWhiteSpace(attribute.Value)) throw Error("x-on requires a command name", attribute.Offset);
        }
        private XTemplateExpression ParseExpression(RawAttribute attribute, string directive) {
            // Parse a template expression with diagnostics tied to its source location.
            if (!attribute.HasValue || string.IsNullOrWhiteSpace(attribute.Value)) throw Error($"Directive '{directive}' requires an expression", attribute.Offset); return ParseExpressionSource(attribute.Value, attribute.Offset);
        }
        private XTemplateExpression ParseExpressionSource(string value, int offset) {
            // Parse the expression text using the original template offset.
            try { return XTemplateExpressions.Parse(value); } catch (XTemplateExpressionException exception) { throw Error(exception.Message, offset + exception.Offset); }
        }
        private static void AddInterpolatedText(List<object> children, string value, int offset) {
            // Split text into literal spans and expression nodes without losing source offsets.
            var position = 0;
            while (position < value.Length) {
                var start = value.IndexOf("{{", position, StringComparison.Ordinal);
                if (start < 0) { if (position < value.Length) children.Add(new XTemplateTextNode(value[position..], offset + position)); return; }
                if (start > position) children.Add(new XTemplateTextNode(value[position..start], offset + position));
                var end = value.IndexOf("}}", start + 2, StringComparison.Ordinal);
                if (end < 0) throw new XTemplateException("Interpolation is missing '}}'", offset + start);
                var source = value[(start + 2)..end];
                if (string.IsNullOrWhiteSpace(source)) throw new XTemplateException("Interpolation expression is empty", offset + start);
                try { children.Add(new XTemplateInterpolationNode(XTemplateExpressions.Parse(source), offset + start)); } catch (XTemplateExpressionException exception) { throw new XTemplateException(exception.Message, offset + start + 2 + exception.Offset); }
                position = end + 2;
            }
        }
        private string ReadName() {
            // Consume the tag name at the current parser position.
            var start = _position; while (_position < _source.Length && (char.IsLetterOrDigit(_source[_position]) || _source[_position] is '-' or ':' or '_')) _position++; if (start == _position) throw Error("Malformed name", start); return _source[start.._position];
        }
        private string ReadAttributeName() {
            // Consume an attribute name without reading its value.
            var start = _position; while (_position < _source.Length && !char.IsWhiteSpace(_source[_position]) && _source[_position] is not '=' and not '>' && !(_source[_position] == '/' && _position + 1 < _source.Length && _source[_position + 1] == '>')) _position++; return _source[start.._position];
        }
        private string ReadAttributeValue() {
            // Read quoted or unquoted markup values according to their delimiters.
            if (_position >= _source.Length) throw Error("Attribute value is missing", _position); if (_source[_position] is '\'' or '"') { var quote = _source[_position++]; var start = _position; while (_position < _source.Length && _source[_position] != quote) _position++; if (_position >= _source.Length) throw Error("Quoted attribute is not closed", start - 1); var value = _source[start.._position]; _position++; return value; } var unquoted = _position; while (_position < _source.Length && !char.IsWhiteSpace(_source[_position]) && _source[_position] != '>') _position++; return _source[unquoted.._position];
        }
        private void SkipWhitespace() {
            // Advance to the next significant token in the markup.
            while (_position < _source.Length && char.IsWhiteSpace(_source[_position])) _position++;
        }
        private static bool IsTagNameStart(char character) {
            // Recognize characters that may begin a tag name.
            return char.IsLetter(character) || character is '_' or ':';
        }
        private static bool IsTagName(string value) {
            // Check the complete static tag name before adding it to the template tree.
            return value.Length > 0 && char.IsLetter(value[0]) && value.All(character => char.IsLetterOrDigit(character) || character is '-' or '_' or ':');
        }
        private static bool IsIdentifier(string value) {
            // Validate a name before adding it to a loop's expression scope.
            return value.Length > 0 && (value[0] is >= 'A' and <= 'Z' or >= 'a' and <= 'z' or '_') && value.Skip(1).All(character => character is >= 'A' and <= 'Z' or >= 'a' and <= 'z' or >= '0' and <= '9' or '_');
        }
        private static bool IsValidAttributeName(string name) {
            // Apply the template attribute name validator before accepting a literal or bound name.
            return XTemplateAttributeNames.IsValid(name);
        }
        private static bool ContainsStyleAttribute(MutableElement element) {
            // Detect inline styling that must obey the parser's style options.
            return element.Attributes.Any(attribute => string.Equals(attribute.Name, "style", StringComparison.OrdinalIgnoreCase)) ||
                element.Children.OfType<MutableElement>().Any(ContainsStyleAttribute);
        }
        private static XTemplateException Error(string message, int offset) {
            // Report the failure with the source offset that identifies the offending input.
            return new(message, offset);
        }
    }
}
