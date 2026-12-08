#!/usr/bin/env bash
set -euo pipefail

# Spec 050 Fase E — Teste da ferramenta de reconcile de migrations
#
# Cobre R8/R9 sem Docker: usa MOCK_QUERY_RESULT e MOCK_MARK_FILE para
# stubs das operacoes de banco (T22).
# - prod sem --force → falha
# - version invalida → falha
# - arquivo ausente → falha
# - ja presente → SKIP
# - caso feliz (stub) → NEW
# - --list com mock → diff listado

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/reconcile_migrations.sh"

tmpdir="$(mktemp -d)"
mock_mark_file="$tmpdir/marks.txt"
passed=0
failed=0

cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT

mkstub_migration() {
  local name="$1"
  local dir="$tmpdir/migrations"
  mkdir -p "$dir"
  cat > "$dir/$name" <<SQL
-- @class: online-safe
-- @requires-backup: false
-- @author: test
-- @created: 2026-06-24
-- @description: test migration for reconcile
SELECT 1;
SQL
}

assert_ok() {
  local label="$1"; shift
  local out rc=0
  out="$("$@" 2>&1)" || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    echo "  ok  $label"
    passed=$((passed + 1))
  else
    echo "  FAIL $label (esperava 0, obteve $rc): $out"
    failed=$((failed + 1))
  fi
}

assert_fail() {
  local label="$1"; shift
  local out rc=0
  out="$("$@" 2>&1)" || rc=$?
  if [[ "$rc" -ne 0 ]]; then
    echo "  ok  $label (rc=$rc)"
    passed=$((passed + 1))
  else
    echo "  FAIL $label (esperava !=0, obteve 0): $out"
    failed=$((failed + 1))
  fi
}

assert_output_contains() {
  local label="$1" pattern="$2"; shift 2
  local out rc=0
  out="$("$@" 2>&1)" || rc=$?
  if [[ "$rc" -eq 0 ]] && grep -qF "$pattern" <<< "$out"; then
    echo "  ok  $label"
    passed=$((passed + 1))
  else
    echo "  FAIL $label (rc=$rc, nao contem \"$pattern\"): $out"
    failed=$((failed + 1))
  fi
}

# ── Fixtures ──
STUB_VERSION="migration_200_test.sql"
STUB_COMPOSE="compose.yml"
mkstub_migration "$STUB_VERSION"
STUB_MIGRATIONS_DIR="$tmpdir/migrations"

echo "=== --mark-applied: sem args ==="
assert_fail "sem args" bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied

echo ""
echo "=== --mark-applied: prod sem --force ==="
assert_fail "prod sem force" \
  env MOCK_QUERY_RESULT="" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "$STUB_VERSION" "docker-compose-prod.yml" "mesas-db"

echo ""
echo "=== --mark-applied: version invalida ==="
assert_fail "sem prefixo migration_" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "foo.sql" "$STUB_COMPOSE" "db"

echo ""
echo "=== --mark-applied: arquivo ausente ==="
assert_fail "arquivo nao existe" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "migration_999_nonexistent.sql" "$STUB_COMPOSE" "db"

echo ""
echo "=== --mark-applied: ja presente (idempotente) ==="
assert_output_contains "skip se ja registrada" "SKIP:" \
  env MOCK_QUERY_RESULT="$STUB_VERSION" MIGRATIONS_DIR="$STUB_MIGRATIONS_DIR" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "$STUB_VERSION" "$STUB_COMPOSE" "db" admin mesas_rpg

echo ""
echo "=== --mark-applied: caso feliz (stub) ==="
assert_output_contains "mark bem-sucedido" "OK: $STUB_VERSION marcada" \
  env MOCK_QUERY_RESULT="" MOCK_MARK_FILE="$mock_mark_file" MIGRATIONS_DIR="$STUB_MIGRATIONS_DIR" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "$STUB_VERSION" "$STUB_COMPOSE" "db" admin mesas_rpg

echo ""
echo "=== --list: sem Docker, os dois caminhos de consulta stubados (deve listar a versao pendente) ==="
# Caminho 1 (_reconcile_query): MOCK_QUERY_RESULT vazio = ledger vazio.
# Caminho 2 (list_pending_by_set_diff -> query_schema_migrations): docker stubado no PATH; to_regclass = t, ledger vazio.
mkdir -p "$tmpdir/bin"
cat > "$tmpdir/bin/docker" <<'SH'
#!/usr/bin/env bash
case "${*: -1}" in *to_regclass*) echo t ;; esac
exit 0
SH
chmod +x "$tmpdir/bin/docker"
assert_output_contains "--list lista STUB_VERSION pendente" "$STUB_VERSION" \
  env MOCK_QUERY_RESULT="" PATH="$tmpdir/bin:$PATH" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --list \
  "$STUB_COMPOSE" "db" admin mesas_rpg "$STUB_MIGRATIONS_DIR"

echo ""
echo "=== --mark-applied: prod force sem DB args (T27) ==="
assert_output_contains "prod force sem DB args" "OK: $STUB_VERSION marcada" \
  env MOCK_QUERY_RESULT="" MOCK_MARK_FILE="$mock_mark_file" MIGRATIONS_DIR="$STUB_MIGRATIONS_DIR" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --mark-applied \
  "$STUB_VERSION" "docker-compose-prod.yml" "mesas-db" --force

echo ""
echo "=== --list: query falha propaga erro (T29) ==="
assert_fail "query falha propaga erro" \
  env MOCK_QUERY_FAIL=true MOCK_QUERY_RESULT="" \
  bash "$SCRIPT_DIR/reconcile_migrations.sh" --list \
  "$STUB_COMPOSE" "db"

# ── query_schema_migrations: docker stubado por função (subshells herdam) ──
# MOCK_DB_FAIL = falha de consulta; MOCK_TABLE_EXISTS = t|f; MOCK_ROWS = linhas do ledger.
docker() {
  local args=("$@")
  if [[ -n "${MOCK_DB_FAIL:-}" ]]; then
    echo "ERROR: mock db failure" >&2
    return 1
  fi
  if [[ "${args[-1]}" == *to_regclass* ]]; then
    printf '%s\n' "${MOCK_TABLE_EXISTS:-t}"
  else
    printf '%s\n' "${MOCK_ROWS:-}"
  fi
}

assert_query_eq() {
  local label="$1" expected="$2" out rc=0
  out="$(query_schema_migrations c s u d 2>&1)" || rc=$?
  if [[ "$rc" -eq 0 && "$out" == "$expected" ]]; then
    echo "  ok  $label"
    passed=$((passed + 1))
  else
    echo "  FAIL $label (rc=$rc, saida: \"$out\")"
    failed=$((failed + 1))
  fi
}

echo ""
echo "=== query_schema_migrations: tabela ausente (banco novo) ==="
export MOCK_TABLE_EXISTS=f
assert_query_eq "tabela ausente = ledger vazio, rc 0" ""
pend_rc=0
pend="$(list_pending_by_set_diff c s u d "$STUB_MIGRATIONS_DIR" 2>&1)" || pend_rc=$?
if [[ "$pend_rc" -eq 0 && "$pend" == "$STUB_VERSION" ]]; then
  echo "  ok  tabela ausente: migration do disco fica pendente"
  passed=$((passed + 1))
else
  echo "  FAIL tabela ausente: pendentes esperado \"$STUB_VERSION\", obteve \"$pend\""
  failed=$((failed + 1))
fi
unset MOCK_TABLE_EXISTS

echo ""
echo "=== query_schema_migrations: caminho feliz ==="
export MOCK_ROWS="$STUB_VERSION"
assert_query_eq "ledger com linhas devolve as linhas" "$STUB_VERSION"
pend_rc=0
pend="$(list_pending_by_set_diff c s u d "$STUB_MIGRATIONS_DIR" 2>&1)" || pend_rc=$?
if [[ "$pend_rc" -eq 0 && -z "$pend" ]]; then
  echo "  ok  caminho feliz: nada pendente"
  passed=$((passed + 1))
else
  echo "  FAIL caminho feliz: pendentes deveria ser vazio, obteve \"$pend\""
  failed=$((failed + 1))
fi
unset MOCK_ROWS

echo ""
echo "=== query_schema_migrations: consulta falha aborta ==="
export MOCK_DB_FAIL=1
assert_fail "consulta falha propaga rc != 0" query_schema_migrations c s u d
assert_fail "list_pending com consulta falha propaga rc != 0" list_pending_by_set_diff c s u d "$STUB_MIGRATIONS_DIR"
export MIGRATIONS_DIR="$STUB_MIGRATIONS_DIR"
mark_fail_file="$tmpdir/marks_db_fail.txt"
export MOCK_MARK_FILE="$mark_fail_file"
assert_fail "mark-applied com consulta falha aborta" cmd_mark_applied "$STUB_VERSION" "$STUB_COMPOSE" db admin mesas_rpg
if [[ ! -f "$mark_fail_file" ]]; then
  echo "  ok  mark-applied com consulta falha NAO grava marca"
  passed=$((passed + 1))
else
  echo "  FAIL mark-applied com consulta falha gravou marca"
  failed=$((failed + 1))
fi
unset MOCK_DB_FAIL MOCK_MARK_FILE MIGRATIONS_DIR

# ── Resultado ──
total=$((passed + failed))
echo ""
echo "migration_reconcile_selftest: $passed/$total passaram"

if [[ "$failed" -gt 0 ]]; then
  echo "::error::$failed teste(s) falharam no migration reconcile self-test" >&2
  exit 1
fi

echo "migration_reconcile_selftest=ok"
