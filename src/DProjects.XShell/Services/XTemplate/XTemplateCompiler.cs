using System.Net;
using System.Text;
using System.Text.Json;

namespace DProjects.XShell.Services.XTemplate {

    // Compiles X Templates to JavaScript renderers and gathers component dependencies and slot metadata.
    public sealed class XTemplateCompiler {

        // inner classes
        private abstract record TemplateNode(int Offset);
        private sealed record TextNode(string Text, int SourceOffset) : TemplateNode(SourceOffset);
        private sealed record ExpressionNode(string Expression, int SourceOffset) : TemplateNode(SourceOffset);
        private sealed record CommentNode(string Text, int SourceOffset) : TemplateNode(SourceOffset);
        private sealed record TemplateAttribute(string Name, string Value, bool HasValue, int Offset);
        private sealed record StructuralDirectiveInfo(StructuralDirectiveKind Kind, TemplateAttribute? Attribute);
        private sealed record LoopDefinition(string Item, string Index, string AbsoluteIndex, string Indent, string Collection);
        private sealed record ElementNode(string Name, List<TemplateAttribute> Attributes, List<TemplateNode> Children, int SourceOffset) : TemplateNode(SourceOffset) {
            public bool HasAttribute(string name) {
                // Check whether the template node declares the named attribute.
                return Attributes.Any(attribute => attribute.Name == name);
            }
            public string? GetAttribute(string name) {
                // Read the authored attribute value without evaluating any binding.
                return Attributes.FirstOrDefault(attribute => attribute.Name == name)?.Value;
            }
        }

        private sealed class HtmlParser(string source) {
            private int mPosition;

            public ElementNode Parse() {
                // Read the template into nodes while retaining offsets for diagnostics.
                var root = new ElementNode("#root", new(), new(), 0);
                var stack = new Stack<ElementNode>();
                stack.Push(root);
                while (mPosition < source.Length) {
                    if (source.AsSpan(mPosition).StartsWith("<!--", StringComparison.Ordinal)) ParseComment(stack.Peek());
                    else if (source[mPosition] == '<' && mPosition + 1 < source.Length && source[mPosition + 1] == '/') ParseClosingTag(stack);
                    else if (source[mPosition] == '<' && mPosition + 1 < source.Length && IsTagNameStart(source[mPosition + 1])) ParseElement(stack);
                    else ParseText(stack.Peek());
                }
                if (stack.Count != 1) throw new InvalidOperationException($"Malformed X template: element <{stack.Peek().Name}> is not closed.");
                return root;
            }

            private void ParseComment(ElementNode parent) {
                // Consume the HTML comment as its own template node.
                var offset = mPosition;
                var end = source.IndexOf("-->", mPosition + 4, StringComparison.Ordinal);
                if (end < 0) throw new InvalidOperationException($"Malformed X template: comment at offset {offset} is not closed.");
                parent.Children.Add(new CommentNode(source[(mPosition + 4)..end], offset));
                mPosition = end + 3;
            }
            private void ParseClosingTag(Stack<ElementNode> stack) {
                // Match the closing tag with the currently open element.
                var offset = mPosition;
                mPosition += 2;
                SkipWhitespace();
                var name = ReadName().ToLowerInvariant();
                SkipWhitespace();
                if (mPosition >= source.Length || source[mPosition] != '>') throw new InvalidOperationException($"Malformed X template closing tag at offset {offset}.");
                mPosition++;
                if (stack.Count == 1 || stack.Peek().Name != name) throw new InvalidOperationException($"Malformed X template: unexpected closing tag </{name}> at offset {offset}.");
                stack.Pop();
            }
            private void ParseElement(Stack<ElementNode> stack) {
                // Read an opening tag and attach the element at the current position in the tree.
                var offset = mPosition++;
                var name = ReadName().ToLowerInvariant();
                if (name is "script" or "style") throw new XTemplateException($"Element <{name}> is not allowed in an XTemplate", offset);
                var attributes = new List<TemplateAttribute>();
                var selfClosing = false;
                while (mPosition < source.Length) {
                    SkipWhitespace();
                    if (mPosition >= source.Length) break;
                    if (source[mPosition] == '>') { mPosition++; break; }
                    if (source[mPosition] == '/' && mPosition + 1 < source.Length && source[mPosition + 1] == '>') { selfClosing = true; mPosition += 2; break; }
                    var attributeOffset = mPosition;
                    var attributeName = NormalizeAttributeName(ReadAttributeName());
                    if (attributeName.Length == 0) throw new InvalidOperationException($"Malformed X template attribute at offset {mPosition}.");
                    if (attributes.Any(attribute => attribute.Name == attributeName)) throw new InvalidOperationException($"Malformed X template: duplicate attribute '{attributeName}' on <{name}>.");
                    SkipWhitespace();
                    var hasValue = mPosition < source.Length && source[mPosition] == '=';
                    var value = "";
                    if (hasValue) { mPosition++; SkipWhitespace(); value = WebUtility.HtmlDecode(ReadAttributeValue()); }
                    attributes.Add(new TemplateAttribute(attributeName, value, hasValue, attributeOffset));
                }
                var element = new ElementNode(name, attributes, new(), offset);
                stack.Peek().Children.Add(element);
                // Only elements with child content remain on the stack for subsequent markup.
                if (selfClosing || VoidElements.Contains(name)) return;
                stack.Push(element);
            }
            private void ParseText(ElementNode parent) {
                // Decode the markup text and split it into literal and expression nodes.
                var offset = mPosition;
                var end = FindNextMarkupStart();
                var value = WebUtility.HtmlDecode(source[mPosition..end]);
                mPosition = end;
                AddInterpolatedText(parent, value, offset);
            }
            private int FindNextMarkupStart() {
                // Scan text until the next point that starts recognized markup.
                var position = mPosition;
                while (position < source.Length) {
                    position = source.IndexOf('<', position);
                    if (position < 0) return source.Length;
                    if (source.AsSpan(position).StartsWith("<!--", StringComparison.Ordinal) ||
                        position + 1 < source.Length && (source[position + 1] == '/' || IsTagNameStart(source[position + 1]))) return position;
                    position++;
                }
                return source.Length;
            }
            private static void AddInterpolatedText(ElementNode parent, string value, int offset) {
                // Split text into literal spans and expression nodes without losing source offsets.
                var position = 0;
                while (position < value.Length) {
                    var start = value.IndexOf("{{", position, StringComparison.Ordinal);
                    if (start < 0) { if (position < value.Length) parent.Children.Add(new TextNode(value[position..], offset + position)); return; }
                    if (start > position) parent.Children.Add(new TextNode(value[position..start], offset + position));
                    var end = value.IndexOf("}}", start + 2, StringComparison.Ordinal);
                    if (end < 0) throw new InvalidOperationException($"Malformed X template interpolation at offset {offset + start}: missing '}}'.");
                    var expression = value[(start + 2)..end];
                    if (string.IsNullOrWhiteSpace(expression)) throw new InvalidOperationException($"Malformed X template interpolation at offset {offset + start}: expression is empty.");
                    parent.Children.Add(new ExpressionNode(expression, offset + start));
                    position = end + 2;
                }
            }
            private string ReadName() {
                // Consume the tag name at the current parser position.
                var start = mPosition;
                while (mPosition < source.Length && (char.IsLetterOrDigit(source[mPosition]) || source[mPosition] is '-' or ':' or '_')) mPosition++;
                if (start == mPosition) throw new InvalidOperationException($"Malformed X template name at offset {start}.");
                return source[start..mPosition];
            }
            private string ReadAttributeName() {
                // Consume an attribute name without reading its value.
                var start = mPosition;
                while (mPosition < source.Length && !char.IsWhiteSpace(source[mPosition]) && source[mPosition] is not '=' and not '>' && !(source[mPosition] == '/' && mPosition + 1 < source.Length && source[mPosition + 1] == '>')) mPosition++;
                return source[start..mPosition];
            }
            private static string NormalizeAttributeName(string rawName) {
                // Normalize ordinary HTML attribute names while preserving directive syntax.
                var bracket = rawName.IndexOf('[', StringComparison.Ordinal);
                if (bracket > 0 && (rawName[..bracket].Equals("x-attr:", StringComparison.OrdinalIgnoreCase) || rawName[..bracket].Equals("x-prop:", StringComparison.OrdinalIgnoreCase))) {
                    return rawName[..bracket].ToLowerInvariant() + rawName[bracket..];
                }
                return rawName.ToLowerInvariant();
            }
            private string ReadAttributeValue() {
                // Read quoted or unquoted markup values according to their delimiters.
                if (mPosition >= source.Length) throw new InvalidOperationException("Malformed X template: attribute value is missing.");
                if (source[mPosition] is '\'' or '"') {
                    var quote = source[mPosition++];
                    var start = mPosition;
                    while (mPosition < source.Length && source[mPosition] != quote) mPosition++;
                    if (mPosition >= source.Length) throw new InvalidOperationException($"Malformed X template: quoted attribute at offset {start - 1} is not closed.");
                    var value = source[start..mPosition];
                    mPosition++;
                    return value;
                }
                var startUnquoted = mPosition;
                while (mPosition < source.Length && !char.IsWhiteSpace(source[mPosition]) && source[mPosition] != '>') mPosition++;
                return source[startUnquoted..mPosition];
            }
            private void SkipWhitespace() {
                // Advance to the next significant token in the markup.
                while (mPosition < source.Length && char.IsWhiteSpace(source[mPosition])) mPosition++;
            }
            private static bool IsTagNameStart(char character) {
                // Recognize characters that may begin a tag name.
                return char.IsLetter(character) || character is '_' or ':';
            }
        }

        // fields
        private static readonly HashSet<string> VoidElements = new(StringComparer.OrdinalIgnoreCase) {
            "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"
        };
        private static readonly string[] PrimaryStructuralDirectiveNames = ["x-if", "x-elseif", "x-else", "x-for", "x-recursive", "x-once"];
        private readonly XTemplateExpressionJavaScriptCompiler _expressionCompiler = new();

        private enum StructuralDirectiveKind {
            None,
            If,
            ElseIf,
            Else,
            For,
            Recursive,
            Once
        }
        private enum ConditionalChainState {
            None,
            Open,
            ClosedByElse
        }

        // methods
        public string Compile(string template) {
            // Return the renderer source without requiring callers to unpack the compilation metadata.
            return CompileArtifact(template).RenderJavaScript;
        }
        public XTemplateCompileResult CompileArtifact(string template) {
            // Produce the renderer and metadata from a shared template parse.
            return CompileArtifact(template, null);
        }
        public XTemplateCompileResult CompileArtifact(string template, string? currentComponentName) {
            // Produce the renderer and metadata from a shared template parse.
            if (template == null) throw new ArgumentNullException(nameof(template));
            var root = new HtmlParser(NormalizeLineEndings(template).Trim()).Parse();
            var indent = "    ";
            ValidateStructuralDirectives(root);
            ValidateConditionalChains(root);
            // Collect the component dependencies and slot names from the same tree used to emit the renderer.
            var dependencies = new Dictionary<string, List<IReadOnlyList<string>>>(StringComparer.Ordinal);
            var slots = new List<string>();
            CollectMetadata(root, currentComponentName, [], dependencies, slots, new HashSet<string>(StringComparer.Ordinal));
            var body = new List<string> {
                indent + "    let _ifs = {};",
                indent + "    let func;"
            };
            if (ContainsDirective(root, "x-is")) body.Add(indent + "    let _tag;");
            body.Add(indent + "    return [");
            var index = 0;
            var scope = new XTemplateExpressionJavaScriptScope(["state"]);
            foreach (var node in root.Children) {
                index += CompileNode(node, index, body, 1, scope);
            }
            body.Add(indent + "    ];");
            var javascript = "(state, handler, invalidate, utils, i18n, renderCount) => {\n" + indent + string.Join("\n" + indent, body) + "\n" + indent + "    }";
            var compiledDependencies = dependencies.Select(item => new XTemplateDependency(item.Key, item.Value)).ToArray();
            return new XTemplateCompileResult(javascript, compiledDependencies, slots);
        }

        // methods private
        private static void CollectMetadata(ElementNode element, string? currentComponentName, IReadOnlyList<string> ancestors, Dictionary<string, List<IReadOnlyList<string>>> dependencies, List<string> slots, HashSet<string> slotNames) {
            // Gather component references and static slot names through the element tree.
            foreach (var child in element.Children.OfType<ElementNode>()) {
                if (child.Name.Contains('-', StringComparison.Ordinal) && !string.Equals(child.Name, currentComponentName, StringComparison.OrdinalIgnoreCase)) {
                    var resource = "component:" + child.Name;
                    if (!dependencies.TryGetValue(resource, out var paths)) {
                        paths = [];
                        dependencies.Add(resource, paths);
                    }
                    if (!paths.Any(path => path.SequenceEqual(ancestors))) paths.Add(ancestors.ToArray());
                }
                if (child.Name == "slot") {
                    ValidateStaticSlotName(child);
                    var slotName = child.GetAttribute("name") ?? "";
                    if (slotNames.Add(slotName)) slots.Add(slotName);
                }
                if (child.HasAttribute("x-pre")) continue;
                var childAncestors = new string[ancestors.Count + 1];
                for (var index = 0; index < ancestors.Count; index++) childAncestors[index] = ancestors[index];
                childAncestors[^1] = child.Name;
                CollectMetadata(child, currentComponentName, childAncestors, dependencies, slots, slotNames);
            }
        }
        private static bool ContainsDirective(ElementNode element, string directive) {
            // Search the renderable descendants while respecting literal content.
            return element.Children.OfType<ElementNode>().Any(child =>
                child.HasAttribute(directive) || !child.HasAttribute("x-pre") && ContainsDirective(child, directive));
        }
        private static void ValidateStaticSlotName(ElementNode element) {
            // Require a slot name that can be resolved during compilation.
            foreach (var attribute in element.Attributes) {
                if (attribute.Name == "x-attr" || attribute.Name.StartsWith("x-attr:[", StringComparison.Ordinal) || attribute.Name == "x-attr:name") {
                    throw TemplateError("Slot names must be declared statically with the 'name' attribute.", element);
                }
            }
        }
        private int CompileNode(TemplateNode node, int index, List<string> javascript, int level, XTemplateExpressionJavaScriptScope scope) {
            // Emit renderer instructions for the node in its current expression scope.
            var indent = new string(' ', (level + 2) * 4);
            if (node is TextNode textNode) {
                javascript.Add($"{indent}utils.createVDOM(\"#text\", null, null, null, null, {{index: {index}}}, {ToJavaScriptString(textNode.Text)}),");
                return 1;
            }
            if (node is ExpressionNode expressionNode) {
                var expression = CompileExpression(expressionNode.Expression, "interpolation", expressionNode.SourceOffset, scope);
                javascript.Add($"{indent}utils.createVDOM(\"#text\", null, null, null, null, {{index: {index}}}, utils.expr.scalar({expression})),");
                return 1;
            }
            if (node is CommentNode commentNode) {
                javascript.Add($"{indent}utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}}}, {ToJavaScriptString(commentNode.Text)}),");
                return 1;
            }

            var element = (ElementNode)node;
            if (element.Name.StartsWith("x:", StringComparison.Ordinal)) throw TemplateError($"Invalid X template node <{element.Name}>.", element);
            var line = new StringBuilder();
            var postLine = new List<string>();
            var post = new List<string>();
            var attributes = new List<string>();
            var properties = new List<string>();
            var styles = new List<string>();
            var events = new List<string>();
            var modelDirectiveCompiled = false;
            var options = new List<string> { $"index:{index}" };
            var classes = new List<string>();
            var childScope = scope;
            var expressionScope = scope;
            var structuralDirective = GetStructuralDirective(element);
            var scopedLoop = structuralDirective.Kind is StructuralDirectiveKind.For or StructuralDirectiveKind.Recursive ? structuralDirective.Attribute : null;
            string? key = null;
            if (scopedLoop != null) {
                var loop = ParseLoop(scopedLoop.Value, scopedLoop.Name, scopedLoop.Name == "x-recursive", element);
                expressionScope = scopedLoop.Name == "x-recursive"
                    ? scope.With(loop.Item, loop.Index, loop.AbsoluteIndex, loop.Indent)
                    : scope.With(loop.Item, loop.Index);
                childScope = expressionScope;
                var keyAttribute = element.Attributes.FirstOrDefault(attribute => attribute.Name == "x-key");
                if (keyAttribute != null) key = CompileKey(loop.Item, keyAttribute);
            }
            var dynamicTagAttribute = element.Attributes.FirstOrDefault(attribute => attribute.Name == "x-is");
            if (dynamicTagAttribute != null && VoidElements.Contains(element.Name)) throw TemplateError($"Directive 'x-is' is not supported on void element <{element.Name}>.", element);
            var elementTag = dynamicTagAttribute == null
                ? ToJavaScriptString(element.Name)
                : $"(_tag = utils.expr.elementTag({CompileExpression(dynamicTagAttribute.Value, dynamicTagAttribute.Name, dynamicTagAttribute.Offset, expressionScope)}, {ToJavaScriptString(element.Name)}))";
            var rewriteTag = dynamicTagAttribute == null ? elementTag : "_tag";
            line.Append(indent).Append("utils.createVDOM(").Append(elementTag);
            string? text = null;
            string? childrenToAppend = null;
            var staticAttributes = element.Attributes.Where(attribute => IsStaticAttribute(attribute.Name) && attribute.Name != "style").ToArray();
            var staticAttributesJavascript = "{" + string.Join(',', staticAttributes.Select(attribute => $"{ToJavaScriptString(attribute.Name)}:{ToJavaScriptString(attribute.Value)}")) + "}";

            // merge static classes into the conditional class binding
            if (element.Attributes.Any(attribute => attribute.Name.StartsWith("x-class:", StringComparison.Ordinal))) {
                var classAttribute = element.GetAttribute("class");
                if (!string.IsNullOrEmpty(classAttribute)) {
                    foreach (var className in classAttribute.Split(' ', StringSplitOptions.RemoveEmptyEntries)) classes.Add(ToJavaScriptString(className));
                }
            }

            // apply the element structural wrapper once, independently of attribute source order
            switch (structuralDirective.Kind) {
                case StructuralDirectiveKind.If:
                    line.Clear().Append(indent).Append($"...((_ifs.c{level} = utils.expr.truthy({CompileExpression(structuralDirective.Attribute!.Value, structuralDirective.Attribute.Name, element.SourceOffset, expressionScope)})) ? [utils.createVDOM({elementTag}");
                    postLine.Add($"] : [utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}}}, 'x-if')]),");
                    break;
                case StructuralDirectiveKind.ElseIf:
                    line.Clear().Append(indent).Append($"...((!_ifs.c{level} && (_ifs.c{level} = utils.expr.truthy({CompileExpression(structuralDirective.Attribute!.Value, structuralDirective.Attribute.Name, element.SourceOffset, expressionScope)}))) ? [utils.createVDOM({elementTag}");
                    postLine.Add($"] : [utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}}}, 'x-elseif')]),");
                    break;
                case StructuralDirectiveKind.Else:
                    if (!string.IsNullOrEmpty(structuralDirective.Attribute!.Value)) throw TemplateError("Directive 'x-else' cannot have a value.", element);
                    line.Clear().Append(indent).Append($"...(!_ifs.c{level} ? [utils.createVDOM({elementTag}");
                    postLine.Add($"] : [utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}}}, 'x-else')]),");
                    break;
                case StructuralDirectiveKind.For:
                    var forLoop = ParseLoop(structuralDirective.Attribute!.Value, structuralDirective.Attribute.Name, false, element);
                    var forType = key == null ? "position" : "key";
                    var forCollection = CompileExpression(forLoop.Collection, structuralDirective.Attribute.Name, element.SourceOffset, scope);
                    javascript.Add($"{indent}utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}, forType:'{forType}'}}, 'x-for-start'),");
                    line.Clear().Append(indent).Append($"...(utils.expr.collection({forCollection}).map(({forLoop.Item}, {forLoop.Index}) => utils.createVDOM({elementTag}");
                    postLine.Add(")),");
                    if (key != null) options.Add($"\"key\":{key}");
                    post.Add($"{indent}utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index}, forType:'{forType}'}}, 'x-for-end'),");
                    break;
                case StructuralDirectiveKind.Recursive:
                    var recursiveLoop = ParseLoop(structuralDirective.Attribute!.Value, structuralDirective.Attribute.Name, true, element);
                    var recursiveForType = key == null ? "position" : "key";
                    var recursiveCollection = CompileExpression(recursiveLoop.Collection, structuralDirective.Attribute.Name, element.SourceOffset, scope);
                    var recursiveCounter = "_counter";
                    while (new[] { recursiveLoop.Item, recursiveLoop.Index, recursiveLoop.AbsoluteIndex, recursiveLoop.Indent }.Contains(recursiveCounter, StringComparer.Ordinal)) recursiveCounter += "_";
                    javascript.Add($"{indent}...(func = (_items, {recursiveLoop.Indent}, wrapper, {recursiveCounter}) => {{ let _itemsArray = utils.expr.collection(_items); let _result = [");
                    indent += "    ";
                    level++;
                    javascript.Add($"{indent}utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index - 1}, forType:'{recursiveForType}'}}, 'x-for-start'),");
                    line.Clear().Append(indent).Append($"...(_itemsArray.map(({recursiveLoop.Item}, {recursiveLoop.Index}) => {{ let {recursiveLoop.AbsoluteIndex} = {recursiveCounter}.value++; let _result = utils.createVDOM({elementTag}");
                    postLine.Add("; return _result;})),");
                    if (key != null) options.Add($"\"key\":{key}");
                    post.Add($"{indent}utils.createVDOM(\"#comment\", null, null, null, null, {{index: {index - 1}, forType:'{recursiveForType}'}}, 'x-for-end'),");
                    var wrapper = element.GetAttribute("x-recursive-wrapper") ?? "";
                    post.Add($"\n    {indent[..^4]}]; if (wrapper) _result = [utils.createVDOM(wrapper, null, null, null, null, {{index:1}}, _result)]; return _result;}})({recursiveCollection}, 0, null, {{value:0}}),");
                    childrenToAppend = $"func(utils.expr.member({recursiveLoop.Item}, \"children\"), {recursiveLoop.Indent} + 1, {ToJavaScriptString(wrapper)}, {recursiveCounter})";
                    break;
                case StructuralDirectiveKind.Once:
                    if (!string.IsNullOrEmpty(structuralDirective.Attribute!.Value)) throw TemplateError("Directive 'x-once' cannot have a value.", element);
                    line.Clear().Append(indent).Append($"...((renderCount==0) ? [utils.createVDOM({elementTag}");
                    postLine.Add($"] : [utils.createVDOM({ToJavaScriptString(element.Name)}, null, null, null, null, {{once:true}})]),");
                    break;
            }

            foreach (var attribute in element.Attributes) {
                var name = attribute.Name;
                var value = attribute.Value;
                if (IsPrimaryStructuralDirective(name) || name == "x-key") {
                    continue;
                } else if (name == "style") {
                    styles.Add(CompileStyles(attribute));
                    continue;
                } else if (name == "x-style") {
                    styles.Add($"utils.expr.styles({CompileExpression(value, name, element.SourceOffset, expressionScope)})");
                    continue;
                } else if (name.StartsWith("x-style:", StringComparison.Ordinal)) {
                    var styleName = name[8..];
                    if (!XTemplateStyleNames.IsValid(styleName)) throw new XTemplateException($"Invalid style property name '{styleName}'", attribute.Offset);
                    styles.Add($"utils.expr.style({ToJavaScriptString(XTemplateStyleNames.Normalize(styleName))}, {CompileExpression(value, name, element.SourceOffset, expressionScope)})");
                    continue;
                } else if (name == "class" && classes.Count > 0) {
                    continue;
                } else if (name == "x-text") {
                    EnsureEmptyElement(element, name);
                    text = $"utils.expr.scalar({CompileExpression(value, name, element.SourceOffset, expressionScope)})";
                } else if (name == "x-html") {
                    EnsureEmptyElement(element, name);
                    var expression = CompileExpression(value, name, element.SourceOffset, expressionScope);
                    options.Add("format:\"html\"");
                    text = $"utils.expr.scalar({expression})";
                } else if (name == "x-children") {
                    text = CompileExpression(value, name, element.SourceOffset, expressionScope);
                    options.Add("format:\"node\"");
                } else if (name == "x-attr") {
                    attributes.Add($"...utils.expr.attributes({CompileExpression(value, name, element.SourceOffset, expressionScope)})");
                } else if (name.StartsWith("x-attr:", StringComparison.Ordinal)) {
                    var expression = CompileExpression(value, name, element.SourceOffset, expressionScope);
                    var attributeName = name[(name.IndexOf(':') + 1)..];
                    if (attributeName.StartsWith('[') && attributeName.EndsWith(']')) attributes.Add($"...utils.expr.dynamicArgument({CompileExpression(attributeName[1..^1], name, element.SourceOffset, expressionScope)}, {expression})");
                    else {
                        if (string.Equals(attributeName, "style", StringComparison.OrdinalIgnoreCase)) throw new XTemplateException("Generic attribute binding cannot target 'style'", attribute.Offset);
                        attributes.Add($"{ToJavaScriptString(attributeName)}:{expression}");
                    }
                } else if (name == "x-prop") {
                    properties.Add($"...utils.expr.properties({CompileExpression(value, name, element.SourceOffset, expressionScope)})");
                } else if (name.StartsWith("x-prop:", StringComparison.Ordinal)) {
                    var expression = CompileExpression(value, name, element.SourceOffset, expressionScope);
                    var propertyName = KebabToCamel(name[(name.IndexOf(':') + 1)..]);
                    if (propertyName.StartsWith('[') && propertyName.EndsWith(']')) properties.Add($"...utils.expr.dynamicProperty({CompileExpression(propertyName[1..^1], name, element.SourceOffset, expressionScope)}, {expression})");
                    else properties.Add($"{propertyName}:{expression}");
                } else if (name.StartsWith("x-on:", StringComparison.Ordinal)) {
                    if (string.IsNullOrWhiteSpace(value)) throw TemplateError($"Directive '{name}' requires an event handler name.", element);
                    var eventName = name[(name.IndexOf(':') + 1)..];
                    if (string.IsNullOrWhiteSpace(eventName)) throw TemplateError("An event binding requires an event name.", element);
                    events.Add($"{ToJavaScriptString(eventName)}: (event) => handler({ToJavaScriptString(value)}, event)");
                } else if (name == "x-recursive-wrapper") {
                    if (!element.HasAttribute("x-recursive")) throw TemplateError("Directive 'x-recursive-wrapper' requires 'x-recursive'.", element);
                } else if (name == "x-show") {
                    options.Add($"show:utils.expr.truthy({CompileExpression(value, name, element.SourceOffset, expressionScope)})");
                } else if (name.StartsWith("x-class:", StringComparison.Ordinal)) {
                    var className = name[(name.IndexOf(':') + 1)..];
                    if (string.IsNullOrWhiteSpace(className)) throw TemplateError("Directive 'x-class' requires a class name.", element);
                    classes.Add($"(utils.expr.truthy({CompileExpression(value, name, element.SourceOffset, expressionScope)}) ? {ToJavaScriptString(className)} : null)");
                } else if (name is "x-model" or "x-model.input") {
                    if (modelDirectiveCompiled) throw TemplateError("An element cannot contain more than one model directive.", element);
                    modelDirectiveCompiled = true;
                    CompileModel(element, value, name == "x-model.input" ? "input" : "change", properties, events, expressionScope);
                } else if (name == "x-is") {
                    continue;
                } else if (name == "x-pre") {
                    if (!string.IsNullOrEmpty(value)) throw TemplateError("Directive 'x-pre' cannot have a value.", element);
                    EnsureRawContentHasNoInlineStyles(element);
                    options.Add("format:\"html\"");
                    text = ToJavaScriptString(SerializeChildren(element));
                } else if (name.StartsWith("x-", StringComparison.Ordinal)) {
                    throw TemplateError($"Invalid X template directive '{name}'.", element);
                } else {
                    attributes.Add($"{ToJavaScriptString(name)}:utils.rewriteAttribute({rewriteTag}, {staticAttributesJavascript}, {ToJavaScriptString(name)}, {ToJavaScriptString(value)})");
                }
            }

            if (classes.Count > 0) attributes.Add($"...{{class:[{string.Join(',', classes)}].filter(c => c).join(' ')}}");
            line.Append(", ").Append(attributes.Count > 0 ? $"{{{string.Join(',', attributes)}}}" : "null");
            line.Append(", ").Append(properties.Count > 0 ? $"{{{string.Join(',', properties)}}}" : "null");
            var styleExpression = styles.Count == 0 ? null : styles.Count == 1 && styles[0] == "{}" ? "{}" : "{" + string.Join(',', styles.Select(style => $"...{style}")) + "}";
            line.Append(", ").Append(styleExpression ?? "null");
            line.Append(", ").Append(events.Count > 0 ? $"{{{string.Join(',', events)}}}" : "null");
            line.Append(", ").Append(options.Count > 0 ? $"{{{string.Join(',', options)}}}" : "null");
            if (text != null) {
                line.Append(", ").Append(text).Append(')').Append(postLine.Count > 0 ? string.Join("", postLine) : ",");
                javascript.Add(line.ToString());
            } else if (element.Children.Count > 0) {
                line.Append(", [");
                javascript.Add(line.ToString());

                for (var childIndex = 0; childIndex < element.Children.Count; childIndex++) {
                    CompileNode(
                        element.Children[childIndex],
                        childIndex,
                        javascript,
                        level + 1,
                        childScope
                    );
                }

                var closing = new StringBuilder(indent);
                closing.Append(']');

                if (childrenToAppend != null) {
                    closing.Append(", ");
                    closing.Append(childrenToAppend);
                }

                closing.Append(')');

                if (postLine.Count > 0) {
                    closing.Append(string.Join("", postLine));
                } else {
                    closing.Append(',');
                }

                javascript.Add(closing.ToString());
            } else {
                line.Append(')').Append(postLine.Count > 0 ? string.Join("", postLine) : ",");
                javascript.Add(line.ToString());
            }
            if (post.Count > 0) javascript.Add(string.Join("", post));
            return 1;
        }
        private void CompileModel(ElementNode element, string expression, string updateEvent, List<string> properties, List<string> events, XTemplateExpressionJavaScriptScope scope) {
            // Generate the model binding and the write-back handler for the input.
            var model = ParseExpression(expression, "x-model", element.SourceOffset);
            if (!XTemplateExpressions.IsAssignable(model)) throw TemplateError("Directive 'x-model' requires an assignable XTemplate expression.", element);
            var value = _expressionCompiler.Compile(model, scope);
            var assignment = _expressionCompiler.CompileAssignment(model, "value", scope);
            var propertyName = "value";
            var propertyValue = value;
            // Statically known input types can bind through properties other than value.
            if (element.Name == "select" && element.HasAttribute("multiple")) throw TemplateError("x-model on select[multiple] is not supported.", element);
            if (!element.HasAttribute("x-is") && element.Name == "input") {
                var type = element.GetAttribute("type");
                if (type == "range") propertyName = "valueAsNumber";
                else if (type == "checkbox") propertyName = "checked";
                else if (type == "radio") {
                    propertyName = "checked";
                    propertyValue = $"function() {{ const modelValue = {value}; return modelValue !== null && utils.expr.scalar(modelValue) === utils.expr.scalar(utils.expr.member(this.attrs, \"value\")); }}";
                }
            }
            properties.Add($"{propertyName}:{propertyValue}");
            events.Add($"'{updateEvent}.stop': (event) => {{ let value = utils.getInputValue(event.target); {assignment}; invalidate(); }}");
        }
        private static LoopDefinition ParseLoop(string value, string directive, bool recursive, ElementNode element) {
            // Split a loop declaration into its collection expression and scoped variables.
            var separator = value.IndexOf(" in ", StringComparison.Ordinal);
            if (separator <= 0 || value.IndexOf(" in ", separator + 4, StringComparison.Ordinal) >= 0) {
                throw TemplateError($"Invalid {directive} expression '{value}'. Expected 'item in collection' or '(item,index) in collection'.", element);
            }
            var variablesText = value[..separator].Trim();
            var collection = value[(separator + 4)..].Trim();
            if (collection.Length == 0) throw TemplateError($"Invalid {directive} expression '{value}': the collection is missing.", element);
            var variables = variablesText.StartsWith('(') && variablesText.EndsWith(')')
                ? variablesText[1..^1].Split(',').Select(item => item.Trim()).ToArray()
                : new[] { variablesText };
            if (variables.Length == 0 || variables.Length > (recursive ? 4 : 2) || variables.Any(item => !IsJavaScriptIdentifier(item))) {
                throw TemplateError($"Invalid {directive} variables '{variablesText}'.", element);
            }
            if (recursive && variables.Distinct(StringComparer.Ordinal).Count() != variables.Length) throw TemplateError("x-recursive variable names must be unique.", element);
            if (recursive && variables.Length < 4 && variables.Contains("indent", StringComparer.Ordinal)) throw TemplateError("x-recursive variable 'indent' must be declared in the fourth tuple position.", element);
            return new LoopDefinition(variables[0], variables.Length > 1 ? variables[1] : "index", variables.Length > 2 ? variables[2] : "indexAbsolute", variables.Length > 3 ? variables[3] : "indent", collection);
        }
        private static void ValidateStructuralDirectives(ElementNode parent) {
            // Reject incompatible structural directives before code generation.
            foreach (var child in parent.Children) {
                if (child is ElementNode element) {
                    var primaryDirectives = PrimaryStructuralDirectiveNames.Where(element.HasAttribute).ToArray();
                    if (primaryDirectives.Length > 1) {
                        var directives = string.Join(", ", primaryDirectives.Select(directive => $"'{directive}'"));
                        throw TemplateError($"Element <{element.Name}> cannot contain more than one primary structural directive: {directives}.", element);
                    }
                    if (element.HasAttribute("x-key") && !element.HasAttribute("x-for") && !element.HasAttribute("x-recursive")) throw TemplateError("Directive 'x-key' requires 'x-for' or 'x-recursive'.", element);
                    if (element.HasAttribute("x-recursive-wrapper") && !element.HasAttribute("x-recursive")) throw TemplateError("Directive 'x-recursive-wrapper' requires 'x-recursive'.", element);
                    ValidateStructuralDirectives(element);
                }
            }
        }
        private static void ValidateConditionalChains(ElementNode parent) {
            // Check that conditional branches are linked to a valid preceding chain.
            var chainState = ConditionalChainState.None;
            foreach (var child in parent.Children) {
                if (child is ElementNode element) {
                    switch (GetStructuralDirective(element).Kind) {
                        case StructuralDirectiveKind.If:
                            chainState = ConditionalChainState.Open;
                            break;
                        case StructuralDirectiveKind.ElseIf:
                            if (chainState != ConditionalChainState.Open) {
                                throw TemplateError("Directive 'x-elseif' requires a preceding 'x-if' or 'x-elseif' conditional chain.", element);
                            }
                            break;
                        case StructuralDirectiveKind.Else:
                            if (chainState != ConditionalChainState.Open) {
                                throw TemplateError("Directive 'x-else' requires a preceding conditional chain.", element);
                            }
                            chainState = ConditionalChainState.ClosedByElse;
                            break;
                        default:
                            chainState = ConditionalChainState.None;
                            break;
                    }
                    ValidateConditionalChains(element);
                } else if (child is not CommentNode && (child is not TextNode text || !string.IsNullOrWhiteSpace(text.Text))) {
                    chainState = ConditionalChainState.None;
                }
            }
        }
        private static StructuralDirectiveInfo GetStructuralDirective(ElementNode element) {
            // Select the structural directive that controls rendering of the element.
            var attribute = element.Attributes.FirstOrDefault(attribute => IsPrimaryStructuralDirective(attribute.Name));
            return attribute == null ? new(StructuralDirectiveKind.None, null) : new(GetStructuralDirectiveKind(attribute.Name), attribute);
        }
        private static bool IsPrimaryStructuralDirective(string name) {
            // Distinguish directives that can control the root of a render operation.
            return GetStructuralDirectiveKind(name) != StructuralDirectiveKind.None;
        }
        private static StructuralDirectiveKind GetStructuralDirectiveKind(string name) {
            // Map the authored directive to its compiler representation.
            return name switch {
                "x-if" => StructuralDirectiveKind.If,
                "x-elseif" => StructuralDirectiveKind.ElseIf,
                "x-else" => StructuralDirectiveKind.Else,
                "x-for" => StructuralDirectiveKind.For,
                "x-recursive" => StructuralDirectiveKind.Recursive,
                "x-once" => StructuralDirectiveKind.Once,
                _ => StructuralDirectiveKind.None
            };
        }
        private static void EnsureEmptyElement(ElementNode element, string directive) {
            // Reject child content on elements reserved for a value binding.
            if (element.Children.Count > 0) throw TemplateError($"Directive '{directive}' requires an empty element.", element);
        }
        private static void EnsureRawContentHasNoInlineStyles(ElementNode element) {
            // Prevent raw markup from bypassing the inline style restrictions.
            foreach (var child in element.Children.OfType<ElementNode>()) {
                var styleAttribute = child.Attributes.FirstOrDefault(attribute => attribute.Name == "style");
                if (styleAttribute != null) throw new XTemplateException("Inline style attributes are not supported inside x-pre raw content", styleAttribute.Offset);
                EnsureRawContentHasNoInlineStyles(child);
            }
        }
        private static string CompileStyles(TemplateAttribute attribute) {
            // Emit the structured style bindings in declaration order.
            var declarations = XTemplateStyleDeclarations.Parse(attribute.Value, attribute.Offset);
            return "{" + string.Join(',', declarations.Select(declaration => $"[{ToJavaScriptString(declaration.Name)}]:{{value:utils.rewriteStyleValue({ToJavaScriptString(declaration.Value)}),priority:{ToJavaScriptString(declaration.Priority)}}}")) + "}";
        }
        private string CompileExpression(string source, string directive, int offset, XTemplateExpressionJavaScriptScope scope) {
            // Lower the parsed expression through the X Template JavaScript helpers.
            return _expressionCompiler.Compile(ParseExpression(source, directive, offset), scope);
        }
        private static XTemplateExpression ParseExpression(string source, string directive, int offset) {
            // Parse a template expression with diagnostics tied to its source location.
            if (string.IsNullOrWhiteSpace(source)) throw new InvalidOperationException($"Directive '{directive}' requires an XTemplate expression at template offset {offset}.");
            try { return XTemplateExpressions.Parse(source); }
            catch (XTemplateExpressionException exception) { throw new InvalidOperationException($"Invalid XTemplate expression '{source}' for directive '{directive}' at template offset {offset}: {exception.Message}", exception); }
        }
        private static string CompileKey(string item, TemplateAttribute attribute) {
            // Validate once and emit ordered lookups that stop at the first usable value.
            var fields = XTemplateParser.ParseKeyFields(attribute.Value)
                ?? throw new InvalidOperationException($"Directive 'x-key' requires a comma-separated list of XTemplate member names at template offset {attribute.Offset}.");
            var lookups = fields.Select(field => $"$key = utils.expr.member({item}, {ToJavaScriptString(field)}); if ($key !== void 0 && $key !== null && $key !== \"\") return $key;");
            return $"(() => {{ let $key; {string.Join(' ', lookups)} return void 0; }})()";
        }
        private static InvalidOperationException TemplateError(string message, ElementNode element) {
            // Report a compiler error at the affected element's source offset.
            return new($"{message} Near <{element.Name}> at template offset {element.Offset}.");
        }
        private static bool IsStaticAttribute(string name) {
            // Distinguish literal attributes from directive-driven values.
            return !name.StartsWith("x-", StringComparison.Ordinal);
        }
        private static bool IsJavaScriptIdentifier(string value) {
            // Check whether the generated JavaScript can refer to this name directly.
            return IsXTemplateIdentifier(value);
        }
        private static bool IsXTemplateIdentifier(string? value) {
            // Require the identifier grammar accepted in an X Template scope.
            return !string.IsNullOrEmpty(value) && (char.IsAsciiLetter(value[0]) || value[0] == '_') && value.Skip(1).All(character => char.IsAsciiLetterOrDigit(character) || character == '_');
        }
        private static string NormalizeLineEndings(string value) {
            // Use consistent newline characters before computing template offsets.
            return value.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        }
        private static string ToJavaScriptString(string value) {
            // Escape text for safe inclusion as a JavaScript string literal.
            return JsonSerializer.Serialize(value);
        }
        private static string KebabToCamel(string value) {
            // Translate the authored attribute spelling to its component property name.
            var result = new StringBuilder(value.Length);
            var upper = false;
            foreach (var character in value) {
                if (character == '-') upper = true;
                else {
                    result.Append(upper ? char.ToUpperInvariant(character) : character);
                    upper = false;
                }
            }
            return result.ToString();
        }
        private static string SerializeChildren(ElementNode element) {
            // Rebuild the element's child markup for a literal-content directive.
            var result = new StringBuilder();
            foreach (var child in element.Children) SerializeNode(child, result);
            return result.ToString();
        }
        private static void SerializeNode(TemplateNode node, StringBuilder result) {
            // Serialize one node using the escaping appropriate to its node type.
            if (node is TextNode text) result.Append(WebUtility.HtmlEncode(text.Text));
            else if (node is ExpressionNode expression) result.Append("{{").Append(expression.Expression).Append("}}");
            else if (node is CommentNode comment) result.Append("<!--").Append(comment.Text).Append("-->");
            else if (node is ElementNode element) {
                result.Append('<').Append(element.Name);
                foreach (var attribute in element.Attributes) {
                    result.Append(' ').Append(attribute.Name);
                    if (attribute.HasValue) result.Append("=\"").Append(WebUtility.HtmlEncode(attribute.Value)).Append('"');
                }
                result.Append('>');
                foreach (var child in element.Children) SerializeNode(child, result);
                if (!VoidElements.Contains(element.Name)) result.Append("</").Append(element.Name).Append('>');
            }
        }
    }
}
