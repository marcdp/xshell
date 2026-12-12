using System.Collections;
using System.Net;
using System.Text;

namespace DProjects.XShell.Services.XTemplate {


    // Reports a template compilation or rendering failure with its source offset.
    public sealed class XTemplateException : Exception {

        // ctor
        public XTemplateException(string message, int offset) : base($"{message} (at template offset {offset}).") {
            Offset = offset;
        }

        // props
        public int Offset { get; }
    }
    internal abstract record XTemplateNode(int Offset);
    internal sealed record XTemplateTextNode(string Text, int Offset) : XTemplateNode(Offset);
    internal sealed record XTemplateRawTextNode(string Text, int Offset) : XTemplateNode(Offset);
    internal sealed record XTemplateRawHtmlNode(string Html, bool ContainsStyleAttributes, int Offset) : XTemplateNode(Offset);
    internal sealed record XTemplateInterpolationNode(XTemplateExpression Expression, int Offset) : XTemplateNode(Offset);
    internal sealed record XTemplateCommentNode(string Text, int Offset) : XTemplateNode(Offset);
    internal sealed record XTemplateStaticAttribute(string Name, string Value, bool HasValue, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateBoundAttribute(string Name, XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateStyleAttribute(string Name, XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateStyleSpread(XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateDynamicAttribute(XTemplateExpression NameExpression, XTemplateExpression ValueExpression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateAttributeSpread(XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateClassAttribute(string Name, XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal sealed record XTemplateShowAttribute(XTemplateExpression Expression, int Offset) : XTemplateElementAttribute(Offset);
    internal abstract record XTemplateElementAttribute(int Offset);
    internal sealed record XTemplateForDefinition(string ItemName, string IndexName, XTemplateExpression Collection, int Offset);
    internal sealed record XTemplateRecursiveDefinition(string ItemName, string IndexName, string AbsoluteIndexName, string IndentName, XTemplateExpression Collection, XTemplateExpression Children, string? WrapperName, int Offset);
    internal sealed record XTemplateSelectModel(object? Value, int Offset);
    internal sealed record XTemplateElementNode(string Name, List<XTemplateElementAttribute> Attributes, List<XTemplateNode> Children, int Offset, XTemplateExpression? If, XTemplateExpression? ElseIf, bool IsElse, XTemplateForDefinition? For, XTemplateRecursiveDefinition? Recursive, XTemplateExpression? Text, XTemplateExpression? Html, XTemplateExpression? Model, XTemplateExpression? ChildrenExpression, XTemplateExpression? ElementName) : XTemplateNode(Offset);
    // Merges rendered attributes while preserving the order in which their names first appeared.
    internal sealed class OrderedAttributes {

        // fields
        private readonly List<KeyValuePair<string, string?>> _items;

        // ctor
        public OrderedAttributes() {
            _items = new();
        }
        public OrderedAttributes(IEnumerable<KeyValuePair<string, string?>> items) {
            _items = new(items);
        }

        // props
        public List<KeyValuePair<string, string?>> Items => _items;

        // methods
        public void Set(string name, string? value) {
            // Update an attribute in place so its original rendering position is retained.
            var index = _items.FindIndex(item => string.Equals(item.Key, name, StringComparison.OrdinalIgnoreCase)); if (index < 0) _items.Add(new(name, value)); else _items[index] = new(name, value);
        }
        public void Remove(string name) {
            // Drop the named attribute without disturbing the other output positions.
            var index = _items.FindIndex(item => string.Equals(item.Key, name, StringComparison.OrdinalIgnoreCase)); if (index >= 0) _items.RemoveAt(index);
        }
        public void AddClass(string name) {
            // Merge class tokens without emitting duplicates.
            var current = _items.FirstOrDefault(item => string.Equals(item.Key, "class", StringComparison.OrdinalIgnoreCase)); var classes = (current.Value ?? string.Empty).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList(); if (!classes.Contains(name, StringComparer.Ordinal)) classes.Add(name); Set("class", string.Join(' ', classes));
        }
        public bool Contains(string name) {
            // Find the attribute regardless of the casing of its name.
            return _items.Any(item => string.Equals(item.Key, name, StringComparison.OrdinalIgnoreCase));
        }
        public string? GetValue(string name) {
            // Read an existing attribute value using case-insensitive name matching.
            return _items.FirstOrDefault(item => string.Equals(item.Key, name, StringComparison.OrdinalIgnoreCase)).Value;
        }
    }
    // Merges rendered style declarations while preserving property order.
    internal sealed class OrderedStyles {

        // fields
        private readonly List<XTemplateStyleDeclaration> mItems = new();

        // props
        public IReadOnlyList<XTemplateStyleDeclaration> Items => mItems;

        // methods
        public void Set(string name, string value, string priority) {
            // Replace an existing style declaration without changing its output position.
            var index = mItems.FindIndex(item => string.Equals(item.Name, name, StringComparison.Ordinal));
            var declaration = new XTemplateStyleDeclaration(name, value, priority);
            if (index < 0) mItems.Add(declaration);
            else mItems[index] = declaration;
        }
    }
    // Controls whether server-rendered templates can contain style attributes, style elements, or scripts.
    public sealed class XTemplateRendererOptions {

        // props
        public bool AllowStyleAttributes { get; init; } = false;
        public bool AllowStyleElements { get; init; } = false;
        public bool AllowScriptElements { get; init; } = false;
    }


    // Renders X Templates to HTML using server-side expression evaluation and object access rules.
    public sealed class XTemplateRenderer {

        // fields
        private const string CollectionSourceError = "XTemplate collection source must be null, a collection, string, object, or non-negative integer number";
        private static readonly HashSet<string> VoidElements = new(StringComparer.OrdinalIgnoreCase) { "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr" };
        private readonly XTemplateRendererOptions mOptions;
        private readonly XTemplateObjectAccess mObjectAccess;
        private readonly string? mLocale;

        // ctor
        public XTemplateRenderer(IEnumerable<IXTemplateObjectAdapter>? objectAdapters = null, string? locale = null, XTemplateRendererOptions? options = null) {
            mObjectAccess = new XTemplateObjectAccess(objectAdapters);
            mLocale = locale;
            mOptions = options ?? new XTemplateRendererOptions();
        }

        // methods
        public string Render(string template, object? state) {
            // Render the template to HTML using the supplied state and renderer options.
            var root = new XTemplateParser(template.Trim(), new XTemplateParserOptions {
                AllowStyleElements = mOptions.AllowStyleElements,
                AllowScriptElements = mOptions.AllowScriptElements
            }).Parse();
            var context = new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = state }, mObjectAccess.Adapters, mLocale);
            var result = new StringBuilder();
            RenderChildren(root.Children, context, result, null);
            return result.ToString();
        }

        // methods private
        private void EnsureAttributeAllowed(string name, int offset) {
            // Enforce the renderer's style restrictions before emitting an attribute.
            if (string.Equals(name, "style", StringComparison.OrdinalIgnoreCase) && !mOptions.AllowStyleAttributes) {
                throw new XTemplateException("Inline style attributes are not allowed by this XTemplate renderer.",offset);
            }
        }
        private void RenderChildren(IReadOnlyList<XTemplateNode> children, XTemplateExpressionContext context, StringBuilder result, XTemplateSelectModel? selectModel) {
            // Render the child sequence while resolving conditional chains.
            for (var index = 0; index < children.Count; index++) {
                if (children[index] is XTemplateElementNode element && element.If != null) {
                    var end = FindConditionalEnd(children, index);
                    var selected = FindSelectedConditionalBranch(children, index, end, context);
                    for (var branchIndex = index; branchIndex <= end; branchIndex++) {
                        var node = children[branchIndex];
                        if (node is XTemplateElementNode branch && (branch.If != null || branch.ElseIf != null || branch.IsElse)) {
                            if (ReferenceEquals(branch, selected)) RenderElement(branch, context, result, selectModel);
                        } else RenderNode(node, context, result, selectModel);
                    }
                    index = end;
                    continue;
                }
                if (children[index] is XTemplateElementNode { ElseIf: not null } or XTemplateElementNode { IsElse: true }) throw new XTemplateException("Conditional branch has no preceding x-if", children[index].Offset);
                RenderNode(children[index], context, result, selectModel);
            }
        }
        private static int FindConditionalEnd(IReadOnlyList<XTemplateNode> children, int start) {
            // Locate the end of the contiguous conditional branches.
            var end = start;
            for (var index = start + 1; index < children.Count; index++) {
                if (children[index] is XTemplateTextNode { Text: var text } && string.IsNullOrWhiteSpace(text)) { end = index; continue; }
                if (children[index] is XTemplateElementNode { ElseIf: not null }) { end = index; continue; }
                if (children[index] is XTemplateElementNode { IsElse: true }) { end = index; break; }
                break;
            }
            return end;
        }
        private static XTemplateElementNode? FindSelectedConditionalBranch(IReadOnlyList<XTemplateNode> children, int start, int end, XTemplateExpressionContext context) {
            // Select the first branch whose condition is satisfied.
            for (var index = start; index <= end; index++) {
                if (children[index] is not XTemplateElementNode element) continue;
                if (element.IsElse) return element;
                var condition = element.If ?? element.ElseIf;
                if (condition != null && IsTruthy(XTemplateExpressions.Evaluate(condition, context), element.Offset)) return element;
            }
            return null;
        }
        private void RenderNode(XTemplateNode node, XTemplateExpressionContext context, StringBuilder result, XTemplateSelectModel? selectModel) {
            // Dispatch the template node to its corresponding renderer.
            switch (node) {
                case XTemplateTextNode text: result.Append(HtmlText(text.Text)); break;
                case XTemplateRawTextNode rawText: result.Append(rawText.Text); break;
                case XTemplateInterpolationNode interpolation: result.Append(HtmlText(ScalarString(XTemplateExpressions.Evaluate(interpolation.Expression, context), interpolation.Offset))); break;
                case XTemplateCommentNode comment: result.Append("<!--").Append(comment.Text).Append("-->"); break;
                case XTemplateRawHtmlNode raw:
                    if (raw.ContainsStyleAttributes) EnsureAttributeAllowed("style", raw.Offset);
                    result.Append(raw.Html);
                    break;
                case XTemplateElementNode element: RenderElement(element, context, result, selectModel); break;
                default: throw new XTemplateException("Unsupported template node", node.Offset);
            }
        }
        private void RenderElement(XTemplateElementNode element, XTemplateExpressionContext context, StringBuilder result, XTemplateSelectModel? selectModel) {
            // Choose how to render the node's structural directive.
            if (element.ChildrenExpression != null) throw new XTemplateException("x-children is not supported by server rendering because it requires browser DOM nodes", element.Offset);
            if (element.Recursive != null) {
                RenderRecursiveItems(element, NormalizeCollection(XTemplateExpressions.Evaluate(element.Recursive.Collection, context), element.Recursive.Offset), context, 0, 0, result, selectModel);
                return;
            }
            if (element.For != null) {
                var collection = XTemplateExpressions.Evaluate(element.For.Collection, context);
                var itemIndex = 0;
                foreach (var item in NormalizeCollection(collection, element.For.Offset)) {
                    var locals = new Dictionary<string, object?> { [element.For.ItemName] = item, [element.For.IndexName] = itemIndex };
                    RenderElementOnce(element, context.With(locals), result, null, selectModel);
                    itemIndex++;
                }
                return;
            }
            RenderElementOnce(element, context, result, null, selectModel);
        }
        private int RenderRecursiveItems(XTemplateElementNode element, IEnumerable<object?> items, XTemplateExpressionContext context, int indexAbsolute, int indent, StringBuilder result, XTemplateSelectModel? selectModel) {
            // Render descendant collections using the recursive iteration scope.
            var definition = element.Recursive!;
            var siblingIndex = 0;
            foreach (var item in items) {
                var currentAbsolute = indexAbsolute++;
                var locals = new Dictionary<string, object?> { [definition.ItemName] = item, [definition.IndexName] = siblingIndex, [definition.AbsoluteIndexName] = currentAbsolute, [definition.IndentName] = indent };
                RenderElementOnce(element, context.With(locals), result, () => {
                    var childItems = NormalizeCollection(XTemplateExpressions.Evaluate(definition.Children, context.With(locals)), definition.Offset);
                    var descendants = new StringBuilder();
                    indexAbsolute = RenderRecursiveItems(element, childItems, context.With(locals), indexAbsolute, indent + 1, descendants, selectModel);
                    if (descendants.Length == 0) return;
                    if (definition.WrapperName == null) result.Append(descendants);
                    else result.Append('<').Append(definition.WrapperName).Append('>').Append(descendants).Append("</").Append(definition.WrapperName).Append('>');
                }, selectModel);
                siblingIndex++;
            }
            return indexAbsolute;
        }
        private void RenderElementOnce(XTemplateElementNode element, XTemplateExpressionContext context, StringBuilder result, Action? renderRecursiveChildren, XTemplateSelectModel? selectModel) {
            // Render one element with the current bindings and children.
            var elementName = element.ElementName == null ? element.Name : XTemplateElementNames.Resolve(XTemplateExpressions.Evaluate(element.ElementName, context), element.Name, element.Offset);
            var attributes = BuildAttributes(element, context);
            var childSelectModel = ApplyModel(element, elementName, context, attributes) ?? selectModel;
            if (elementName == "option" && selectModel != null) {
                var content = new StringBuilder();
                RenderElementContent(element, context, content, renderRecursiveChildren, null);
                ApplyOptionSelection(attributes, selectModel, HtmlTextContent(content.ToString()));
                AppendElementStart(elementName, element, attributes, result);
                result.Append(content).Append("</").Append(elementName).Append('>');
                return;
            }
            AppendElementStart(elementName, element, attributes, result);
            if (VoidElements.Contains(elementName)) return;
            RenderElementContent(element, context, result, renderRecursiveChildren, childSelectModel);
            result.Append("</").Append(elementName).Append('>');
        }
        private void RenderElementContent(XTemplateElementNode element, XTemplateExpressionContext context, StringBuilder result, Action? renderRecursiveChildren, XTemplateSelectModel? selectModel) {
            // Choose between authored children and an explicit content binding.
            if (element.Text != null) result.Append(HtmlText(ScalarString(XTemplateExpressions.Evaluate(element.Text, context), element.Offset)));
            else if (element.Html != null) result.Append(ScalarString(XTemplateExpressions.Evaluate(element.Html, context), element.Offset));
            else RenderChildren(element.Children, context, result, selectModel);
            renderRecursiveChildren?.Invoke();
        }
        private void AppendElementStart(string elementName, XTemplateElementNode element, IEnumerable<KeyValuePair<string, string?>> attributes, StringBuilder result) {
            // Write the opening markup using escaped attribute values.
            result.Append('<').Append(elementName);
            foreach (var attribute in attributes) {
                EnsureAttributeAllowed(attribute.Key, element.Offset);
                result.Append(' ').Append(attribute.Key);
                if (attribute.Value != null) result.Append("=\"").Append(HtmlAttribute(attribute.Value)).Append('"');
            }
            result.Append('>');
        }
        private List<KeyValuePair<string, string?>> BuildAttributes(XTemplateElementNode element, XTemplateExpressionContext context) {
            // Resolve literal and bound attributes while combining the element's style declarations.
            var attributes = new OrderedAttributes();
            var styles = new OrderedStyles();
            var hasShow = false;
            var isHidden = false;
            var hasLiteralStyle = false;
            var hasStylePlaceholder = false;
            // Reserve the style attribute's output position while merging declarations from all sources.
            foreach (var attribute in element.Attributes) {
                switch (attribute) {
                    case XTemplateStaticAttribute staticAttribute:
                        if (string.Equals(staticAttribute.Name, "style", StringComparison.OrdinalIgnoreCase)) {
                            EnsureAttributeAllowed("style", staticAttribute.Offset);
                            foreach (var declaration in XTemplateStyleDeclarations.Parse(staticAttribute.Value, staticAttribute.Offset)) styles.Set(declaration.Name, declaration.Value, declaration.Priority);
                            hasLiteralStyle = true;
                            hasStylePlaceholder = true;
                            attributes.Set("style", null);
                        } else attributes.Set(staticAttribute.Name, staticAttribute.HasValue ? staticAttribute.Value : null);
                        break;
                    case XTemplateAttributeSpread spread: AddSpread(attributes, XTemplateExpressions.Evaluate(spread.Expression, context), spread.Offset); break;
                    case XTemplateStyleSpread styleSpread:
                        var styleCount = styles.Items.Count;
                        AddStyleSpread(styles, XTemplateExpressions.Evaluate(styleSpread.Expression, context), styleSpread.Offset);
                        if (styles.Items.Count != styleCount) {
                            hasStylePlaceholder = true;
                            attributes.Set("style", null);
                        }
                        break;
                    case XTemplateBoundAttribute bound: SetBoundAttribute(attributes, bound.Name, XTemplateExpressions.Evaluate(bound.Expression, context), bound.Offset); break;
                    case XTemplateStyleAttribute styleAttribute:
                        var evaluatedStyleValue = XTemplateExpressions.Evaluate(styleAttribute.Expression, context);
                        if (evaluatedStyleValue == null) break;
                        var styleValue = ScalarString(evaluatedStyleValue, styleAttribute.Offset);
                        EnsureAttributeAllowed("style", styleAttribute.Offset);
                        styles.Set(styleAttribute.Name, styleValue, string.Empty);
                        hasStylePlaceholder = true;
                        attributes.Set("style", null);
                        break;
                    case XTemplateDynamicAttribute dynamicAttribute:
                        var name = ScalarString(XTemplateExpressions.Evaluate(dynamicAttribute.NameExpression, context), dynamicAttribute.Offset);
                        if (!IsValidAttributeName(name)) throw new XTemplateException($"Invalid dynamic attribute name '{name}'", dynamicAttribute.Offset);
                        SetBoundAttribute(attributes, name, XTemplateExpressions.Evaluate(dynamicAttribute.ValueExpression, context), dynamicAttribute.Offset);
                        break;
                    case XTemplateClassAttribute classAttribute:
                        if (IsTruthy(XTemplateExpressions.Evaluate(classAttribute.Expression, context), classAttribute.Offset)) attributes.AddClass(classAttribute.Name);
                        break;
                    case XTemplateShowAttribute showAttribute:
                        hasShow = true;
                        isHidden |= !IsTruthy(XTemplateExpressions.Evaluate(showAttribute.Expression, context), showAttribute.Offset);
                        break;
                }
            }
            if (hasShow) {
                if (isHidden) {
                    styles.Set("display", "none", string.Empty);
                    hasStylePlaceholder = true;
                    attributes.Set("style", null);
                }
            }
            if (styles.Items.Count > 0) attributes.Set("style", XTemplateStyleDeclarations.Serialize(styles.Items));
            else if (hasLiteralStyle) attributes.Set("style", string.Empty);
            else if (hasStylePlaceholder) attributes.Remove("style");
            return attributes.Items;
        }
        private static XTemplateSelectModel? ApplyModel(XTemplateElementNode element, string elementName, XTemplateExpressionContext context, List<KeyValuePair<string, string?>> attributes) {
            // Apply the element-specific model value to the rendered attributes or option state.
            if (element.Model == null) return null;
            var modelValue = XTemplateExpressions.Evaluate(element.Model, context);
            var values = new OrderedAttributes(attributes);
            // Defer select bindings to option rendering. Inputs receive their model attributes directly.
            if (elementName == "select") {
                if (values.Contains("multiple")) throw new XTemplateException("x-model on select[multiple] is not supported by server rendering", element.Offset);
                return new XTemplateSelectModel(modelValue, element.Offset);
            }
            if (elementName != "input") return null;
            var type = values.GetValue("type")?.ToLowerInvariant() ?? "text";
            if (type == "checkbox") { if (IsTruthy(modelValue, element.Offset)) values.Set("checked", null); else values.Remove("checked"); }
            else if (type == "radio") {
                var value = values.GetValue("value") ?? string.Empty;
                if (modelValue != null && ScalarString(modelValue, element.Offset) == value) values.Set("checked", null); else values.Remove("checked");
            } else if (modelValue == null) values.Remove("value");
            else values.Set("value", ScalarString(modelValue, element.Offset));
            attributes.Clear();
            attributes.AddRange(values.Items);
            return null;
        }
        private static void ApplyOptionSelection(List<KeyValuePair<string, string?>> attributes, XTemplateSelectModel selectModel, string textContent) {
            // Compare the option value with the enclosing select model before writing selected.
            var values = new OrderedAttributes(attributes);
            var optionValue = values.Contains("value") ? values.GetValue("value") ?? string.Empty : textContent;
            if (selectModel.Value != null && ScalarString(selectModel.Value, selectModel.Offset) == optionValue) values.Set("selected", null);
            else values.Remove("selected");
            attributes.Clear();
            attributes.AddRange(values.Items);
        }
        private void AddSpread(OrderedAttributes attributes, object? value, int offset) {
            // Include scalar members from an object spread as bound attributes.
            if (value == null) return;
            foreach (var member in ObjectMembers(value, offset)) {
                if (member.Value is string or bool or byte or sbyte or short or ushort or int or uint or long or ulong or float or double or decimal) SetBoundAttribute(attributes, member.Key, member.Value, offset);
            }
        }
        private void AddStyleSpread(OrderedStyles styles, object? value, int offset) {
            // Validate and merge the exposed properties of a style object.
            if (value == null || !mObjectAccess.CanAdapt(value)) throw new XTemplateException("x-style requires an object", offset);
            foreach (var member in ObjectMembers(value, offset)) {
                if (!XTemplateStyleNames.IsValid(member.Key)) throw new XTemplateException($"Invalid style property name '{member.Key}'", offset);
                if (member.Value == null) continue;
                var name = XTemplateStyleNames.Normalize(member.Key);
                var styleValue = ScalarString(member.Value, offset);
                EnsureAttributeAllowed("style", offset);
                styles.Set(name, styleValue, string.Empty);
            }
        }
        private void SetBoundAttribute(OrderedAttributes attributes, string name, object? value, int offset) {
            // Apply a binding with the renderer's boolean and scalar attribute semantics.
            if (!IsValidAttributeName(name)) throw new XTemplateException($"Invalid attribute name '{name}'", offset);
            EnsureAttributeAllowed(name, offset);
            if (value == null || value is false) { attributes.Remove(name); return; }
            if (value is true) { attributes.Set(name, null); return; }
            if (value is string text) { attributes.Set(name, text); return; }
            if (IsNumeric(value)) { attributes.Set(name, ScalarString(NormalizeNumber(value, offset), offset)); return; }
            var keys = ObjectMembers(value, offset).Where(member => IsTruthy(member.Value, offset)).Select(member => member.Key);
            attributes.Set(name, string.Join(' ', keys));
        }
        private IEnumerable<object?> NormalizeCollection(object? value, int offset) {
            // Adapt the supported collection values to the iteration representation.
            if (value == null) return Array.Empty<object?>();
            if (value is bool) throw new XTemplateException(CollectionSourceError, offset);
            if (IsNumeric(value)) {
                var number = NormalizeNumber(value, offset);
                if (!double.IsFinite(number) || number < 0 || number != Math.Truncate(number)) throw new XTemplateException(CollectionSourceError, offset);
                if (number > int.MaxValue) throw new XTemplateException("x-for numeric source is too large", offset);
                return Enumerable.Range(1, (int)number).Cast<object?>();
            }
            if (value is string text) return text.EnumerateRunes().Select(rune => (object?)rune.ToString()).ToArray();
            if (mObjectAccess.CanAdapt(value)) return ObjectMembers(value, offset).Select(member => (object?)member.Key).ToArray();
            if (value is IEnumerable enumerable) return enumerable.Cast<object?>().ToArray();
            return ObjectMembers(value, offset).Select(member => (object?)member.Key).ToArray();
        }
        private IEnumerable<KeyValuePair<string, object?>> ObjectMembers(object value, int offset) {
            // Read exposed object members and report any failure at the binding site.
            try { return mObjectAccess.GetMembers(value).ToArray(); }
            catch (XTemplateObjectAccessException exception) { throw new XTemplateException(exception.Message, offset); }
            catch (Exception exception) { throw new XTemplateException($"Unable to enumerate exposed object members: {exception.Message}", offset); }
        }
        private static bool IsNumeric(object? value) {
            // Check whether the value is one of the runtime's supported numeric types.
            return XTemplateValues.IsNumeric(value);
        }
        private static double NormalizeNumber(object value, int offset) {
            // Convert a value to the numeric representation used by X Templates.
            try { return XTemplateValues.NormalizeNumber(value); }
            catch (XTemplateValueException exception) { throw new XTemplateException(exception.Message, offset); }
        }
        private static bool IsTruthy(object? value, int offset) {
            // Apply X Template truthiness rules to the value.
            try { return XTemplateValues.IsTruthy(value); }
            catch (XTemplateValueException exception) { throw new XTemplateException(exception.Message, offset); }
        }
        private static string ScalarString(object? value, int offset) {
            // Convert a scalar using template formatting and retain its source offset on failure.
            try { return XTemplateValues.ToScalarString(value); }
            catch (XTemplateValueException exception) { throw new XTemplateException(exception.Message, offset); }
        }
        private static string HtmlText(string value) {
            // Escape a scalar for the HTML text context.
            return value.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal).Replace(">", "&gt;", StringComparison.Ordinal);
        }
        private static string HtmlTextContent(string html) {
            // Escape text while preserving the renderer's text-content behavior.
            var text = new StringBuilder();
            var inTag = false;
            char quote = '\0';
            foreach (var character in html) {
                if (!inTag) {
                    if (character == '<') inTag = true;
                    else text.Append(character);
                } else if (quote != '\0') {
                    if (character == quote) quote = '\0';
                } else if (character is '\'' or '"') quote = character;
                else if (character == '>') inTag = false;
            }
            return WebUtility.HtmlDecode(text.ToString());
        }
        private static string HtmlAttribute(string value) {
            // Escape the string for an HTML attribute value.
            return HtmlText(value).Replace("\"", "&quot;", StringComparison.Ordinal).Replace("'", "&#39;", StringComparison.Ordinal);
        }
        private static bool IsValidAttributeName(string name) {
            // Apply the template attribute name validator before accepting a literal or bound name.
            return XTemplateAttributeNames.IsValid(name);
        }
    }


}
