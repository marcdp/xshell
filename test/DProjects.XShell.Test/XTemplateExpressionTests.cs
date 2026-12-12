using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Checks the X Template expression grammar, evaluation semantics, and supported value transformers.
    public sealed class XTemplateExpressionTests {

        // methods
        [Fact]
        public void ParsesStructuralAstWithPrecedence() {
            // Verify that the expression runtime parses structural ast with precedence.
            var expression = XTemplateExpressions.Parse("state.items[index].price + 3 / 12");

            var add = Assert.IsType<BinaryExpression>(expression);
            Assert.Equal("+", add.Operator);
            Assert.IsType<MemberAccessExpression>(add.Left);
            var divide = Assert.IsType<BinaryExpression>(add.Right);
            Assert.Equal("/", divide.Operator);
        }
        [Theory]
        [InlineData("1 + 2 * 3", 7d)]
        [InlineData("(1 + 2) * 3", 9d)]
        [InlineData("10 - 3 - 2", 5d)]
        [InlineData("20 / 5 / 2", 2d)]
        public void EvaluatesArithmeticPrecedenceAndAssociativity(string source, double expected) {
            // Verify that the expression runtime evaluates arithmetic precedence and associativity.
            Assert.Equal(expected, XTemplateExpressions.Evaluate(source, Context()));
        }
        [Fact]
        public void EvaluatesRepresentativeExpressionsAgainstExplicitContext() {
            // Verify that the expression runtime evaluates representative expressions against explicit context.
            var context = Context(new {
                state = new { value = 2, array = new[] { new { var2 = 4 } }, index = 0, val1 = false, variable = (string?)null, enabled = true, disabled = false, price = 2, quantity = 3, tax = .5, items = new[] { new { name = "A" }, new { name = "B" } } },
                item = new { name = "A" }, index = 1
            });

            Assert.Equal(3d, XTemplateExpressions.Evaluate("state.value + 1", context));
            Assert.Equal(4.25d, XTemplateExpressions.Evaluate("state.array[state.index].var2 + 3 / 12", context));
            Assert.Equal("232", XTemplateExpressions.Evaluate("state.val1 ? '123' : '232'", context));
            Assert.Equal("default", XTemplateExpressions.Evaluate("state.variable ?? 'default'", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("state.enabled && !state.disabled", context));
            Assert.Equal(6.5d, XTemplateExpressions.Evaluate("(state.price * state.quantity) + state.tax", context));
            Assert.Equal("A", XTemplateExpressions.Evaluate("item.name", context));
            Assert.Equal("B", XTemplateExpressions.Evaluate("state.items[index].name", context));
        }
        [Fact]
        public void UsesCaseSensitiveDataOnlyMemberAccessAndNullPropagation() {
            // Verify that the expression runtime uses case sensitive data only member access and null propagation.
            var context = Context(new { state = new { Name = "Ada", user = (object?)null }, map = new Dictionary<string, object?> { ["value"] = 12 } });

            Assert.Equal("Ada", XTemplateExpressions.Evaluate("state.Name", context));
            Assert.Null(XTemplateExpressions.Evaluate("state.name", context));
            Assert.Equal("Anonymous", XTemplateExpressions.Evaluate("state.user.name ?? 'Anonymous'", context));
            Assert.Equal(12d, XTemplateExpressions.Evaluate("map['value']", context));
            Assert.Null(XTemplateExpressions.Evaluate("state.ToString", context));
        }
        [Fact]
        public void AppliesStringLengthAndRejectsNumericStringIndexing() {
            // Verify that the expression runtime applies string length and rejects numeric string indexing.
            var context = Context(new {
                state = new {
                    text = "A😀",
                    items = new[] { "first", "second" },
                    map = new Dictionary<string, object?> { ["name"] = "Ada" }
                }
            });

            Assert.Equal(3d, XTemplateExpressions.Evaluate("state.text.length", context));
            Assert.Equal("first", XTemplateExpressions.Evaluate("state.items[0]", context));
            Assert.Equal("Ada", XTemplateExpressions.Evaluate("state.map[\"name\"]", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("\"abc\"[0]", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("\"abc\"[1]", context));
        }
        [Fact]
        public void SupportsStringsEscapesAndConcatenation() {
            // Verify that the expression runtime supports strings escapes and concatenation.
            var context = Context(new { state = new { name = "Ada" } });

            Assert.Equal("Hello Ada", XTemplateExpressions.Evaluate("'Hello ' + state.name", context));
            Assert.Equal("a\n\t\\\"'", XTemplateExpressions.Evaluate("\"a\\n\\t\\\\\\\"\\'\"", context));
            Assert.Equal("x1true", XTemplateExpressions.Evaluate("'x' + 1 + true", context));
        }
        [Fact]
        public void AcceptsRawSurrogatePairsInStrings() {
            // Verify that the expression runtime accepts raw surrogate pairs in strings.
            var scalar = char.ConvertFromUtf32(0x10000);

            Assert.Equal(scalar, XTemplateExpressions.Evaluate($"\"{scalar}\"", Context()));
        }
        [Fact]
        public void RejectsUnpairedRawSurrogatesInStrings() {
            // Verify that the expression runtime rejects unpaired raw surrogates in strings.
            var highSurrogate = "\uD800";
            var lowSurrogate = "\uDC00";

            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse($"\"{highSurrogate}\""));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse($"\"{lowSurrogate}\""));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse($"\"{highSurrogate}x\""));
        }
        [Fact]
        public void PreservesEscapedSurrogateValidation() {
            // Verify that the expression runtime preserves escaped surrogate validation.
            Assert.Equal(char.ConvertFromUtf32(0x10000), XTemplateExpressions.Evaluate(@"""\uD800\uDC00""", Context()));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse(@"""\uD800"""));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse(@"""\uDC00"""));
        }
        [Fact]
        public void ImplementsStrictEqualityAndComparison() {
            // Verify that the expression runtime implements strict equality and comparison.
            var context = Context();

            Assert.Equal(false, XTemplateExpressions.Evaluate("1 == '1'", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("null == null", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("'a' < 'b'", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("true < 1", context));
        }
        [Fact]
        public void OrdersStringsByUnicodeScalarSequence() {
            // Verify that the expression runtime orders strings by Unicode scalar sequence.
            var context = Context(new {
                asciiA = "a",
                asciiB = "b",
                prefixShort = "A",
                prefixLong = "AA",
                bmpPrivateUse = "\uE000", // U+E000
                supplementary = "\U00010000", // U+10000
                supplementaryPrefixLower = "A\U00010000", // U+10000 after equal U+0041
                supplementaryPrefixHigher = "A\U00010001" // U+10001 after equal U+0041
            });

            Assert.Equal(true, XTemplateExpressions.Evaluate("asciiA < asciiB", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("prefixShort < prefixLong", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("prefixLong > prefixShort", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("bmpPrivateUse < supplementary", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("supplementary > bmpPrivateUse", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("bmpPrivateUse <= supplementary", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("supplementary >= bmpPrivateUse", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("supplementaryPrefixLower < supplementaryPrefixHigher", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("supplementaryPrefixHigher > supplementaryPrefixLower", context));
        }
        [Fact]
        public void ImplementsXTemplateTruthiness() {
            // Verify that the expression runtime implements X Template truthiness.
            var context = Context(new { empty = "", nonEmpty = "x", zero = 0, number = 2, array = Array.Empty<int>(), data = new { } });

            Assert.Equal(true, XTemplateExpressions.Evaluate("!null && !false && !zero && !empty", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("number && nonEmpty && array && data ? true : false", context));
        }
        [Theory]
        [InlineData("false && (1 / 0)", false)]
        [InlineData("true || (1 / 0)", true)]
        [InlineData("1 ?? (1 / 0)", 1d)]
        [InlineData("true ? 1 : (1 / 0)", 1d)]
        public void ShortCircuitsOperatorsAndConditional(string source, object expected) {
            // Verify that the expression runtime short circuits operators and conditional.
            Assert.Equal(expected, XTemplateExpressions.Evaluate(source, Context()));
        }
        [Fact]
        public void HonorsCoalesceAndConditionalPrecedence() {
            // Verify that the expression runtime honors coalesce and conditional precedence.
            var context = Context(new { a = (object?)null, b = false, c = "yes", d = "no" });

            Assert.Equal("no", XTemplateExpressions.Evaluate("a ?? b ? c : d", context));
            Assert.Equal("fallback", XTemplateExpressions.Evaluate("a ?? a ?? 'fallback'", context));
        }
        [Theory]
        [InlineData("state.name", true)]
        [InlineData("state.items[index].value", true)]
        [InlineData("state", false)]
        [InlineData("state.a + state.b", false)]
        [InlineData("state.value ?? 'default'", false)]
        [InlineData("state.condition ? state.a : state.b", false)]
        public void IdentifiesAssignableExpressions(string source, bool expected) {
            // Verify that the expression runtime identifies assignable expressions.
            Assert.Equal(expected, XTemplateExpressions.IsAssignable(XTemplateExpressions.Parse(source)));
        }
        [Theory]
        [InlineData("foo()")]
        [InlineData("state.foo()")]
        [InlineData("state.value = 3")]
        [InlineData("state.value++")]
        [InlineData("++state.value")]
        [InlineData("[1, 2, 3]")]
        [InlineData("{ value: 1 }")]
        [InlineData("1e3")]
        [InlineData("'unterminated")]
        public void RejectsUnsupportedSyntax(string source) {
            // Verify that the expression runtime rejects unsupported syntax.
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse(source));
        }
        [Fact]
        public void RejectsUnknownHostIdentifiersAndDoesNotInvokeMethods() {
            // Verify that the expression runtime rejects unknown host identifiers and does not invoke methods.
            var context = Context(new { state = new { value = 1 } });

            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("window.location", context));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Evaluate("state.GetType()", context));
        }
        [Fact]
        public void ParsesAndEvaluatesTransformerPipelinesWithConditionalPrecedence() {
            // Verify that the expression runtime parses and evaluates transformer pipelines with conditional precedence.
            var context = Context(new { state = new { price = 12.5, decimals = 2, name = "  ada  " } });

            var transform = Assert.IsType<TransformExpression>(XTemplateExpressions.Parse("state.name | trim | upper"));
            Assert.Equal(new[] { "trim", "upper" }, transform.Transformers.Select(transformer => transformer.Name));
            var predicate = Assert.IsType<TransformExpression>(XTemplateExpressions.Parse("state.name | trim | startsWith('A')"));
            Assert.Equal(new[] { "trim", "startsWith" }, predicate.Transformers.Select(transformer => transformer.Name));
            Assert.Equal("13.50", XTemplateExpressions.Evaluate("state.price + 1 | number(2)", context));
            Assert.Equal("A", XTemplateExpressions.Evaluate("true ? 'a' : 'b' | upper", context));
            Assert.Equal("A", XTemplateExpressions.Evaluate("true ? ('a' | upper) : 'b'", context));
            Assert.Equal("B", XTemplateExpressions.Evaluate("false ? 'a' : ('b' | upper)", context));
            Assert.Equal("ADA", XTemplateExpressions.Evaluate("state.name | trim | upper", context));
            Assert.Equal("12.50", XTemplateExpressions.Evaluate("state.price | number(state.decimals)", context));
            Assert.False(XTemplateExpressions.IsAssignable(XTemplateExpressions.Parse("state.price | number(2)")));
        }
        [Fact]
        public void ImplementsTransformerNullShortCircuitingAndErrors() {
            // Verify that the expression runtime implements transformer null short circuiting and errors.
            Assert.Null(XTemplateExpressions.Evaluate("null | number(1 / 0) | upper", Context()));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | unknownTransformer", Context()));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | number(-1)", Context()));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse("formatPrice(state.price)"));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse("state.price.toFixed(2)"));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse("1 === 1"));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => XTemplateExpressions.Parse("1 !== 2"));
        }
        [Fact]
        public void StringifyProducesDisplayTextForJsonCompatibleValues() {
            // Verify that stringify produces display text for JSON compatible values.
            var state = new Dictionary<string, object?> {
                ["text"] = "Hello", ["integer"] = 123, ["floating"] = 12.5, ["trueValue"] = true, ["falseValue"] = false,
                ["missing"] = null, ["array"] = new object?[] { "A", "B" }, ["emptyArray"] = Array.Empty<object>(),
                ["object"] = new Dictionary<string, object?> { ["city"] = "Barcelona", ["details"] = new Dictionary<string, object?> { ["active"] = true } },
                ["emptyObject"] = new Dictionary<string, object?>()
            };
            var context = Context(new { state });

            Assert.Equal("Hello", XTemplateExpressions.Evaluate("state.text | stringify", context));
            Assert.Equal("123", XTemplateExpressions.Evaluate("state.integer | stringify", context));
            Assert.Equal("12.5", XTemplateExpressions.Evaluate("state.floating | stringify", context));
            Assert.Equal("true", XTemplateExpressions.Evaluate("state.trueValue | stringify", context));
            Assert.Equal("false", XTemplateExpressions.Evaluate("state.falseValue | stringify", context));
            Assert.Equal(string.Empty, XTemplateExpressions.Evaluate("state.missing | stringify", context));
            Assert.Equal("[\"A\",\"B\"]", XTemplateExpressions.Evaluate("state.array | stringify", context));
            Assert.Equal("[]", XTemplateExpressions.Evaluate("state.emptyArray | stringify", context));
            Assert.Equal("{\"city\":\"Barcelona\",\"details\":{\"active\":true}}", XTemplateExpressions.Evaluate("state.object | stringify", context));
            Assert.Equal("{}", XTemplateExpressions.Evaluate("state.emptyObject | stringify", context));
        }
        [Fact]
        public void StringifyRejectsArgumentsAndNonJsonCompatibleValues() {
            // Verify that stringify rejects arguments and non JSON compatible values.
            var cyclic = new Dictionary<string, object?>();
            cyclic["self"] = cyclic;
            var context = Context(new { state = new { cyclic, nonFinite = double.PositiveInfinity } });

            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'value' | stringify(1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("state.cyclic | stringify", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("state.nonFinite | stringify", context));
        }
        [Fact]
        public void AppliesStringPredicateTransformersWithTypedResults() {
            // Verify that the expression runtime applies string predicate transformers with typed results.
            var context = Context();

            Assert.Equal(true, XTemplateExpressions.Evaluate("'abcdef' | startsWith('abc')", context));
            Assert.Equal(false, XTemplateExpressions.Evaluate("'abcdef' | startsWith('def')", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("'abcdef' | endsWith('def')", context));
            Assert.Equal(false, XTemplateExpressions.Evaluate("'abcdef' | endsWith('abc')", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("'abcdef' | contains('cd')", context));
            Assert.Equal(false, XTemplateExpressions.Evaluate("'abcdef' | contains('xy')", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("' abc ' | trim | startsWith('a')", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("12.5 | number(1) | endsWith('5')", context));
            Assert.Equal(true, XTemplateExpressions.Evaluate("'😀value' | startsWith('😀')", context));
            Assert.Null(XTemplateExpressions.Evaluate("null | endsWith(1 / 0)", context));
        }
        [Theory]
        [InlineData("Hello World", "hello-world")]
        [InlineData("  Hello, World!  ", "hello-world")]
        [InlineData("Crème brûlée", "creme-brulee")]
        [InlineData("España", "espana")]
        [InlineData("Über uns", "uber-uns")]
        [InlineData("foo___bar", "foo-bar")]
        [InlineData("Foo / Bar / Baz", "foo-bar-baz")]
        [InlineData("東京 News", "東京-news")]
        [InlineData("C++", "c")]
        [InlineData("C#", "c")]
        [InlineData("", "")]
        [InlineData("---", "")]
        [InlineData("e\u0301", "e")]
        [InlineData("ﬁ Title", "fi-title")]
        [InlineData("𠀀 News", "𠀀-news")]
        public void SlugFollowsTheUnicodeConformanceCases(string input, string expected) {
            // Compare slug output with the expected values for the Unicode fixtures.
            Assert.Equal(expected, XTemplateExpressions.Evaluate("state.value | slug", Context(new { state = new { value = input } })));
        }
        [Fact]
        public void SlugPropagatesNullAndRejectsArgumentsAndNonStringInput() {
            // Verify that slug propagates null and rejects arguments and non string input.
            Assert.Null(XTemplateExpressions.Evaluate("null | slug(1 / 0)", Context()));
            var arguments = Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'title' | slug(1)", Context()));
            Assert.Contains("Transformer 'slug' received an invalid argument count", arguments.Message);
            var input = Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("123 | slug", Context()));
            Assert.Contains("Transformer 'slug' requires a string input", input.Message);
        }
        [Theory]
        [InlineData("en-US")]
        [InlineData("es-ES")]
        [InlineData("tr-TR")]
        public void SlugIsLocaleInvariant(string locale) {
            // Verify that slug is locale invariant.
            Assert.Equal("istanbul", XTemplateExpressions.Evaluate("'İstanbul' | slug", Context(locale: locale)));
        }
        [Theory]
        [InlineData("1 | startsWith('1')")]
        [InlineData("'abc' | startsWith(1)")]
        [InlineData("'abc' | startsWith()")]
        [InlineData("'abc' | startsWith('a', 'b')")]
        [InlineData("1 | endsWith('1')")]
        [InlineData("'abc' | endsWith(1)")]
        [InlineData("'abc' | contains()")]
        [InlineData("'abc' | contains('a', 'b')")]
        [InlineData("1 | contains('1')")]
        [InlineData("'abc' | contains(1)")]
        [InlineData("'abc' | endsWith('c') | upper")]
        public void RejectsInvalidTransformerCompositionAndPredicateArguments(string source) {
            // Verify that the expression runtime rejects invalid transformer composition and predicate arguments.
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate(source, Context()));
        }
        [Fact]
        public void FormatsNumbersPercentAndCurrenciesAcrossTheLocaleProfile() {
            // Verify that the expression runtime formats numbers percent and currencies across the locale profile.
            Assert.Equal("12", XTemplateExpressions.Evaluate("12 | number", Context()));
            Assert.Equal(XTemplateExpressions.Evaluate("12.3456 | number", Context()), XTemplateExpressions.Evaluate("12.3456 | number()", Context()));
            Assert.Equal("12.346", XTemplateExpressions.Evaluate("12.3456 | number", Context()));
            Assert.Equal("12.50", XTemplateExpressions.Evaluate("12.5 | number(2)", Context()));
            Assert.Equal("1.3", XTemplateExpressions.Evaluate("1.25 | number(1)", Context()));
            Assert.Equal("-1.3", XTemplateExpressions.Evaluate("-1.25 | number(1)", Context()));
            Assert.Equal("¥1,235", XTemplateExpressions.Evaluate("1234.5 | currency('JPY')", Context(locale: "en-US")));
            Assert.Equal("€1,234.500", XTemplateExpressions.Evaluate("1234.5 | currency('EUR', 3)", Context(locale: "en-US")));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('eur')", Context()));
        }
        [Theory]
        [InlineData("en-US", "1,234.50", "25.0%", "€1,234.50", "September", "I", "i")]
        [InlineData("es-ES", "1.234,50", "25,0\u00A0%", "1.234,50\u00A0€", "septiembre", "I", "i")]
        [InlineData("tr-TR", "1.234,50", "%25,0", "1.234,50\u00A0€", "Eylül", "İ", "ı")]
        public void MeetsTheLocaleTransformerConformanceProfile(string locale, string number, string percent, string currency, string month, string upper, string lower) {
            // Verify that the expression runtime meets the locale transformer conformance profile.
            var context = Context(locale: locale);

            Assert.Equal(number, XTemplateExpressions.Evaluate("1234.5 | number(2)", context));
            Assert.Equal(percent, XTemplateExpressions.Evaluate("0.25 | percent(1)", context));
            Assert.Equal(currency, XTemplateExpressions.Evaluate("1234.5 | currency('EUR')", context));
            Assert.Equal(month, XTemplateExpressions.Evaluate("'2026-09-24' | date('MMMM')", context));
            Assert.Equal(upper, XTemplateExpressions.Evaluate("'i' | upper", context));
            Assert.Equal(lower, XTemplateExpressions.Evaluate("'I' | lower", context));
        }
        [Fact]
        public void MeetsTheTurkishCasingConformanceProfile() {
            // Verify that the expression runtime meets the turkish casing conformance profile.
            var context = Context(locale: "tr-TR");

            Assert.Equal("i", XTemplateExpressions.Evaluate("'İ' | lower", context));
            Assert.Equal("I", XTemplateExpressions.Evaluate("'ı' | upper", context));
        }
        [Fact]
        public void RejectsInvalidTransformerArgumentsAndInputs() {
            // Verify that the expression runtime rejects invalid transformer arguments and inputs.
            var context = Context(new { state = new { value = double.MaxValue } });

            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | number(-1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | number(1.5)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | number(16)", context));
            Assert.Equal(XTemplateExpressions.Evaluate("1 | percent", context), XTemplateExpressions.Evaluate("1 | percent()", context));
            Assert.Equal("100.00\u00A0%", XTemplateExpressions.Evaluate("1 | percent(2)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | percent(-1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | percent(1.5)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("state.value | percent", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency()", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('Usd')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency(123)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('EUR', -1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('EUR', 1.5)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | currency('XYZ')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'x' | upper(1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'x' | lower(1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'x' | trim('x')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | upper", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | lower", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("1 | trim", context));
        }
        [Fact]
        public void RejectsInvalidDateAndTimeTransformerValues() {
            // Verify that the expression runtime rejects invalid date and time transformer values.
            var context = Context();

            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24' | date()", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("123 | date('yyyy')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24' | date('yyyy', 1)", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24' | date('HH:mm')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24' | date('unsupported-token')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-02-30' | date('yyyy-MM-dd')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime()", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("123 | datetime('yyyy-MM-dd HH:mm')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime('--')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24T21:15:00' | datetime('HH:mm')", context));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | time('yyyy')", context));
            Assert.Equal("21:15", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | time('HH:mm')", context));
            Assert.Equal("21:15:00", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | time('HH:mm:ss')", context));
        }
        [Fact]
        public void FormatsDatesTimesAndLocaleAwareTextWithoutLocalTimeConversion() {
            // Verify that the expression runtime formats dates times and locale aware text without local time conversion.
            Assert.Equal("24/09/2026", XTemplateExpressions.Evaluate("'2026-09-24' | date('dd/MM/yyyy')", Context()));
            Assert.Equal("septiembre", XTemplateExpressions.Evaluate("'2026-09-24' | date('MMMM')", Context(locale: "es-ES")));
            Assert.Equal("2026", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime('yyyy')", Context()));
            Assert.Equal("21:15", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime('HH:mm')", Context()));
            Assert.Equal("2026-09-24", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime('yyyy-MM-dd')", Context()));
            Assert.Equal("2026-09-24 21:15:00", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00Z' | datetime('yyyy-MM-dd HH:mm:ss')", Context()));
            Assert.Equal("24/09/2026 21:15:00", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00+02:00' | datetime('dd/MM/yyyy HH:mm:ss')", Context()));
            Assert.Equal("21:15", XTemplateExpressions.Evaluate("'2026-09-24T21:15:00+02:00' | time('HH:mm')", Context()));
            Assert.Equal("İ", XTemplateExpressions.Evaluate("'i' | upper", Context(locale: "tr-TR")));
            Assert.Equal("ı", XTemplateExpressions.Evaluate("'I' | lower", Context(locale: "tr-TR")));
            Assert.Equal("value", XTemplateExpressions.Evaluate("'\u2002value\u2002' | trim", Context()));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24T21:15:00' | datetime('HH:mm')", Context()));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("'2026-09-24' | date('QQ')", Context()));
        }

        // methods private
        private static XTemplateExpressionContext Context(object? values = null, string? locale = null) {
            // Expose the fixture values as expression identifiers using the requested formatting locale.
            var identifiers = values == null ? new Dictionary<string, object?>() : values.GetType().GetProperties().ToDictionary(property => property.Name, property => property.GetValue(values));
            return new XTemplateExpressionContext(identifiers, new[] { new XTemplateReflectionObjectAdapter() }, locale);
        }
    }
}
