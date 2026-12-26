"""Предварительные проверки ответов до исполнения независимых тестов в изоляции."""
import ast
import subprocess

from generate_sandbox import isolated_command


class Rejected(ValueError):
    """Безопасное пояснение для повторного задания. Сырые ответы и тесты сюда не передаются."""


IMPORTS = {
    "__future__": {"annotations"},
    "decimal": {"Decimal", "InvalidOperation", "ROUND_HALF_UP"},
    "datetime": {"date", "datetime", "timedelta"},
    "typing": {"Any", "Dict", "List", "Tuple", "Optional", "Union", "Iterable", "Iterator",
               "Mapping", "MutableMapping", "Sequence", "Literal", "Callable", "Set"},
    "csv": {"writer", "QUOTE_MINIMAL", "QUOTE_ALL", "QUOTE_NONNUMERIC"},
    "io": {"BytesIO", "StringIO"},
    "openpyxl": {"Workbook"},
}
BUILTINS = {
    "len", "range", "min", "max", "sum", "abs", "round", "zip", "enumerate", "reversed",
    "sorted", "next", "iter", "isinstance", "int", "float", "str", "bool", "tuple", "list",
    "set", "dict", "bytes", "any", "all", "ValueError", "TypeError", "KeyError",
}
METHODS = {
    "append", "extend", "items", "keys", "values", "get", "copy", "update", "setdefault",
    "strip", "lstrip", "rstrip", "startswith", "endswith", "join", "encode", "replace",
    "split", "lower", "upper", "isoformat", "quantize", "normalize", "as_tuple",
    "writerow", "writerows", "getvalue", "cell", "save", "close", "seek",
}
ATTRIBUTES = {
    "days", "active", "worksheets", "title", "freeze_panes", "data_type", "number_format",
    "value", "max_row", "max_column", "row", "column", "coordinate",
}


def check_python(code, function):
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        raise Rejected(f"Ошибка синтаксиса Python в строке {exc.lineno}.") from None
    modules = {"__future__", "decimal", "typing"}
    modules.update({"datetime"} if function == "analyze" else {"csv", "io", "openpyxl"})
    if not any(isinstance(s, ast.FunctionDef) and s.name == function for s in tree.body):
        raise Rejected(f"Не определена функция {function}.")
    calls = BUILTINS.copy()
    methods = METHODS.union(*(IMPORTS[name] for name in modules))
    attributes = ATTRIBUTES | methods
    buffers = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            if any(name.name not in modules for name in node.names):
                raise Rejected("Используй только библиотеки из контракта.")
        elif isinstance(node, ast.ImportFrom):
            if (node.level or node.module not in modules
                    or any(name.name not in IMPORTS[node.module] for name in node.names)):
                raise Rejected("Проверь импорты. Используй только имена из контракта.")
            calls.update(alias.asname or alias.name for alias in node.names)
        elif isinstance(node, (ast.ClassDef, ast.AsyncFunctionDef, ast.Global, ast.Nonlocal)):
            raise Rejected("Используй только обычные функции и константы.")
        elif isinstance(node, ast.Attribute) and node.attr not in attributes:
            raise Rejected(f"Недопустимый атрибут в строке {node.lineno}. Используй простые операции из контракта.")
        elif isinstance(node, ast.Name) and (node.id.startswith("__") or node.id in {
            "open", "eval", "exec", "compile", "getattr", "setattr", "delattr",
            "globals", "locals", "vars", "input", "breakpoint", "help",
        }):
            raise Rejected("Служебные имена Python запрещены.")
        elif isinstance(node, ast.FunctionDef):
            if node.decorator_list:
                raise Rejected("Не используй декораторы.")
            calls.add(node.name)
        elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.withitem)):
            if isinstance(node, ast.withitem):
                targets, value = [node.optional_vars], node.context_expr
            else:
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                value = node.value
            if (isinstance(value, ast.Call) and
                    (isinstance(value.func, ast.Name) and value.func.id == "BytesIO" or
                     isinstance(value.func, ast.Attribute) and value.func.attr == "BytesIO")):
                buffers.update(t.id for t in targets if isinstance(t, ast.Name))
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if isinstance(node.func, ast.Attribute) and node.func.attr == "save":
            if (len(node.args) != 1 or not isinstance(node.args[0], ast.Name)
                    or node.args[0].id not in buffers):
                raise Rejected("Сохраняй книгу в именованный буфер BytesIO.")
        if isinstance(node.func, ast.Name) and node.func.id in calls:
            continue
        if isinstance(node.func, ast.Attribute) and node.func.attr in methods:
            continue
        raise Rejected(f"Недопустимый вызов в строке {node.lineno}. Используй простые операции из контракта.")


# Обе библиотеки Babel входят в lock-файл фронтенда. Разбираем JSX как данные.
JSX_CHECK = r"""
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const code = require('node:fs').readFileSync(0, 'utf8');
const parts = ['MeterHeader', 'MeterFilters', 'MeterTable', 'MeterRow', 'MeterEditor', 'MeterRemoval'];
const modules = new Map([
  ['react', ['useState']],
  ['react-router-dom', ['useSearchParams']],
  ['../api/client', ['metersApi']],
  ['../components/MeterDirectory', parts]
]);
const denied = new Set([
  'Import', 'ImportExpression', 'MetaProperty', 'WithStatement', 'DebuggerStatement',
  'JSXMemberExpression', 'JSXNamespacedName', 'JSXSpreadAttribute', 'TaggedTemplateExpression',
  'ThisExpression', 'ExportAllDeclaration', 'ExportNamedDeclaration', 'ClassDeclaration'
]);
const globals = new Set(['URLSearchParams', 'String', 'Boolean', 'undefined']);
const unsafe = new Set(['__proto__', 'prototype', 'constructor', 'dangerouslySetInnerHTML']);
const source = parser.parse(code, { sourceType: 'module', plugins: ['jsx'] });
function check(condition) { if (!condition) process.exit(2); }
traverse(source, {
  enter({node}) {
    check(!denied.has(node.type));
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      check(!node.computed || node.property.type === 'NumericLiteral');
      if (node.object.name === 'metersApi') check(['create','update','remove'].includes(node.property.name));
      if (node.object.name === 'React') check(node.property.name === 'useState');
    }
  },
  ImportDeclaration({node}) {
    const names = modules.get(node.source.value);
    check(names);
    for (const spec of node.specifiers) {
      check((spec.type === 'ImportDefaultSpecifier' && node.source.value === 'react' && spec.local.name === 'React')
        || (spec.type === 'ImportSpecifier' && names.includes(spec.imported.name) && spec.local.name === spec.imported.name));
    }
  },
  ReferencedIdentifier(path) {
    const {name} = path.node;
    if (path.node.type !== 'JSXIdentifier') check(globals.has(name) || path.scope.getBinding(name));
  },
  Identifier({node}) { check(!unsafe.has(node.name)); },
  JSXIdentifier({node}) { check(!unsafe.has(node.name)); },
  JSXOpeningElement({node}) {
    check(parts.includes(node.name.name) || (node.name.name === 'section' && node.attributes.length === 1
      && node.attributes[0].name?.name === 'className' && node.attributes[0].value?.value === 'paper directory-panel'));
  }
});
"""


def check_jsx(build, code):
    command = isolated_command(build, "frontend", ["node", "-e", JSX_CHECK])
    result = subprocess.run(command, input=code.encode(), timeout=30, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
    if result.returncode:
        raise Rejected("Ошибка JSX. Проверь синтаксис, именованные импорты без псевдонимов, компоненты, "
                       'литерал className="paper directory-panel" и явные пропсы без spread. Читай поля '
                       "через точку, не используй Number и произвольный HTML.")
