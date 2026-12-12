using System.Globalization;
using System.Text.Json;

namespace DProjects.XShell.Services.XTemplate {

    // Lowers validated expression trees and assignment targets to JavaScript for the browser renderer.
    internal sealed class XTemplateExpressionJavaScriptCompiler {

        // methods
        public string Compile(XTemplateExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Compile the source with the template and resource rules for its module.
            if (expression == null) throw new ArgumentNullException(nameof(expression));
            if (scope == null) throw new ArgumentNullException(nameof(scope));
            return CompileExpression(expression, scope);
        }
        public string CompileAssignment(XTemplateExpression expression, string valueExpression, XTemplateExpressionJavaScriptScope scope) {
            // Generate a write to the assignable target in the active JavaScript scope.
            if (!XTemplateExpressions.IsAssignable(expression)) throw new XTemplateExpressionSyntaxException("x-model requires an assignable expression", expression.Offset);
            var (root, segments) = GetAssignmentPath(expression);
            var path = string.Join(", ", segments.Select(segment => segment switch {
                MemberAccessExpression member => $"{{kind:\"member\", name:{ToJavaScriptString(member.MemberName)}}}",
                IndexAccessExpression index => $"{{kind:\"index\", value:() => {CompileExpression(index.Index, scope)}}}",
                _ => throw new XTemplateExpressionSyntaxException("x-model requires an assignable expression", segment.Offset)
            }));
            return $"utils.expr.assign({CompileIdentifier(root, scope)}, [{path}], {valueExpression})";
        }

        // methods private
        private string CompileExpression(XTemplateExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Lower the parsed expression through the X Template JavaScript helpers.
            return expression switch {
                LiteralExpression literal => CompileLiteral(literal),
                IdentifierExpression identifier => CompileIdentifier(identifier, scope),
                MemberAccessExpression member => $"utils.expr.member({CompileExpression(member.Target, scope)}, {ToJavaScriptString(member.MemberName)})",
                IndexAccessExpression index => $"utils.expr.index({CompileExpression(index.Target, scope)}, {CompileExpression(index.Index, scope)})",
                UnaryExpression unary => CompileUnary(unary, scope),
                BinaryExpression binary => CompileBinary(binary, scope),
                ConditionalExpression conditional => $"utils.expr.conditional(() => {CompileExpression(conditional.Condition, scope)}, () => {CompileExpression(conditional.WhenTrue, scope)}, () => {CompileExpression(conditional.WhenFalse, scope)})",
                TransformExpression transform => CompileTransform(transform, scope),
                _ => throw new XTemplateExpressionSyntaxException("Unsupported XTemplate expression node", expression.Offset)
            };
        }
        private static string CompileLiteral(LiteralExpression expression) {
            // Emit the JavaScript representation of a literal value.
            return expression.Value switch {
                null => "null",
                true => "true",
                false => "false",
                double number when double.IsFinite(number) => number.ToString("R", CultureInfo.InvariantCulture),
                string text => ToJavaScriptString(text),
                _ => throw new XTemplateExpressionSyntaxException("Unsupported XTemplate literal", expression.Offset)
            };
        }
        private static string CompileIdentifier(IdentifierExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Resolve a name against the current JavaScript expression scope.
            if (!scope.Contains(expression.Name)) throw new XTemplateExpressionSyntaxException($"Unknown XTemplate identifier '{expression.Name}'", expression.Offset);
            return expression.Name;
        }
        private string CompileUnary(UnaryExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Emit the runtime helper for the unary operation.
            var operand = CompileExpression(expression.Operand, scope);
            return expression.Operator switch {
                "!" => $"utils.expr.not({operand})",
                "+" => $"utils.expr.unaryPlus({operand})",
                "-" => $"utils.expr.unaryMinus({operand})",
                _ => throw new XTemplateExpressionSyntaxException($"Unsupported unary operator '{expression.Operator}'", expression.Offset)
            };
        }
        private string CompileBinary(BinaryExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Emit the binary expression with its required evaluation order.
            if (expression.Operator is "&&" or "||" or "??") {
                var shortCircuitMethod = expression.Operator switch { "&&" => "and", "||" => "or", _ => "coalesce" };
                return $"utils.expr.{shortCircuitMethod}(() => {CompileExpression(expression.Left, scope)}, () => {CompileExpression(expression.Right, scope)})";
            }
            var method = expression.Operator switch {
                "+" => "add", "-" => "subtract", "*" => "multiply", "/" => "divide", "%" => "modulo",
                "==" => "equal", "!=" => "notEqual", "<" => "less", "<=" => "lessOrEqual", ">" => "greater", ">=" => "greaterOrEqual",
                _ => throw new XTemplateExpressionSyntaxException($"Unsupported binary operator '{expression.Operator}'", expression.Offset)
            };
            return $"utils.expr.{method}({CompileExpression(expression.Left, scope)}, {CompileExpression(expression.Right, scope)})";
        }
        private string CompileTransform(TransformExpression expression, XTemplateExpressionJavaScriptScope scope) {
            // Emit a transformer invocation and its argument expressions.
            var value = CompileExpression(expression.Source, scope);
            foreach (var transformer in expression.Transformers) {
                var arguments = string.Join(", ", transformer.Arguments.Select(argument => CompileExpression(argument, scope)));
                value = $"utils.expr.transform({value}, {ToJavaScriptString(transformer.Name)}, () => [{arguments}], i18n)";
            }
            return value;
        }
        private static (IdentifierExpression Root, IReadOnlyList<XTemplateExpression> Segments) GetAssignmentPath(XTemplateExpression expression) {
            // Collect the root and member segments of an assignable expression.
            var segments = new List<XTemplateExpression>();
            while (expression is MemberAccessExpression or IndexAccessExpression) {
                switch (expression) {
                    case MemberAccessExpression member:
                        segments.Add(member);
                        expression = member.Target;
                        break;
                    case IndexAccessExpression index:
                        segments.Add(index);
                        expression = index.Target;
                        break;
                }
            }
            segments.Reverse();
            if (expression is not IdentifierExpression root) throw new XTemplateExpressionSyntaxException("x-model requires an assignable expression", expression.Offset);
            return (root, segments);
        }
        private static string ToJavaScriptString(string value) {
            // Escape text for safe inclusion as a JavaScript string literal.
            return JsonSerializer.Serialize(value);
        }
    }

    // Tracks which identifiers compiled expressions can reference in their current scope.
    internal sealed class XTemplateExpressionJavaScriptScope {

        // fields
        private readonly HashSet<string> _identifiers;

        // ctor
        public XTemplateExpressionJavaScriptScope(IEnumerable<string> identifiers) {
            _identifiers = new HashSet<string>(identifiers ?? throw new ArgumentNullException(nameof(identifiers)), StringComparer.Ordinal);
        }

        // methods
        public bool Contains(string name) {
            // Check whether the current scope makes the identifier available.
            return _identifiers.Contains(name);
        }
        public XTemplateExpressionJavaScriptScope With(params string[] identifiers) {
            // Create the child expression scope with the caller's additional bindings.
            return new(_identifiers.Concat(identifiers));
        }
    }
}
