package search

import (
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/uptrace/bun"
)

func texts(tokens []Token) []string {
	out := make([]string, len(tokens))
	for i, t := range tokens {
		out[i] = t.Text
	}
	return out
}

func TestBigram(t *testing.T) {
	t.Parallel()
	for text, want := range map[string][]string{
		"全文搜索":           {"全文", "文搜", "搜索"},
		"搜":              {"搜"},
		"Go语言, iPhone15": {"go", "语言", "iphone15"},
		"ＡＢＣ１２３":         {"abc123"},
		"東京タワーへ行く":       {"東京", "京タ", "タワ", "ワー", "ーへ", "へ行", "行く"},
		"한국어 검색":         {"한국", "국어", "검색"},
		"café naïve":     {"café", "naïve"},
		"  !!  ":         nil,
	} {
		if got := texts(Bigram.Index(text)); !slices.Equal(got, want) {
			t.Errorf("%q: %q, want %q", text, got, want)
		}
	}
	// 位置是原文中的字节位置
	text := "Ａ全文"
	for _, tok := range Bigram.Index(text) {
		if tok.Text == "a" && text[tok.Start:tok.End] != "Ａ" || tok.Text == "全文" && text[tok.Start:tok.End] != "全文" {
			t.Errorf("token %+v covers %q", tok, text[tok.Start:tok.End])
		}
	}
}

func TestParseQuery(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]queryTerms{
		"datab":                 {terms: []string{"datab"}, prefix: true},
		"datab ":                {terms: []string{"datab"}},
		"go go":                 {terms: []string{"go"}, prefix: true},
		"a b a":                 {terms: []string{"b", "a"}, prefix: true},
		"全文搜索":                  {terms: []string{"全文", "文搜", "搜索"}, prefix: true},
		strings.Repeat("x", 40): {terms: []string{strings.Repeat("x", maxTerm)}, prefix: true},
	} {
		if got := parseQuery(Bigram, text); !reflect.DeepEqual(got, want) {
			t.Errorf("%q: %+v, want %+v", text, got, want)
		}
	}
	many := strings.Repeat("词 ", 40)
	if got := parseQuery(Bigram, strings.Repeat("a", 1)+" "+many); len(got.terms) > maxQueryTerms {
		t.Errorf("%d terms", len(got.terms))
	}
}

func TestTermTruncatesOnRuneBoundary(t *testing.T) {
	t.Parallel()
	s := term(strings.Repeat("中", 20)) // 60 字节
	if len(s) != 30 || s != strings.Repeat("中", 10) {
		t.Fatalf("term = %q (%d bytes)", s, len(s))
	}
}

// TestEncodingOrder 确保编码后的值按字节比较的顺序与值的大小顺序一致。
func TestEncodingOrder(t *testing.T) {
	t.Parallel()
	type doc struct {
		I int64     `search:"filter"`
		U uint      `search:"filter"`
		F float64   `search:"filter"`
		T time.Time `search:"filter"`
		B bool      `search:"filter"`
		S string    `search:"text"`
	}
	s, err := parseSchema(reflect.TypeFor[doc]())
	if err != nil {
		t.Fatal(err)
	}
	for name, values := range map[string][]any{
		"I": {int64(math.MinInt64), int64(-100), int64(-1), int64(0), int64(1), int64(99), int64(math.MaxInt64)},
		"U": {uint(0), uint(9), uint(10), uint(math.MaxUint)},
		"F": {math.Inf(-1), -1e10, -1.5, -0.0001, 0.0, 0.0001, 2.5, 1e10, math.Inf(1)},
		"T": {time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 1, 1, 0, 0, 0, 0, time.FixedZone("x", 8*3600)), time.Date(2026, 1, 1, 0, 0, 0, 1, time.UTC)},
		"B": {false, true},
	} {
		f := s.filters[name]
		var prev string
		for i, v := range values {
			enc, err := f.encodeAny(v)
			if err != nil {
				t.Fatal(err)
			}
			if i > 0 && enc <= prev {
				t.Errorf("%s: %v encodes to %q, not after %q", name, v, enc, prev)
			}
			prev = enc
		}
	}
	if got := s.filters["I"].decode(mustEncode(t, s.filters["I"], int64(-42))); got != "-42" {
		t.Errorf("decode int = %q", got)
	}
	if got := s.filters["F"].decode(mustEncode(t, s.filters["F"], -1.5)); got != "-1.5" {
		t.Errorf("decode float = %q", got)
	}
	if _, err := s.filters["F"].encodeAny(math.NaN()); err == nil {
		t.Error("NaN encoded")
	}
	if _, err := s.filters["I"].encodeAny("1"); err == nil {
		t.Error("string encoded as int")
	}
}

func mustEncode(t *testing.T, f *field, v any) string {
	t.Helper()
	s, err := f.encodeAny(v)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestHighlight(t *testing.T) {
	t.Parallel()
	q := parseQuery(Bigram, "搜索引擎")
	s, ok := highlight(Bigram, q, "用搜索引擎和引擎盖")
	want := Snippet{{Text: "用"}, {Text: "搜索引擎", Mark: true}, {Text: "和"}, {Text: "引擎", Mark: true}, {Text: "盖"}}
	if !ok || !slices.Equal(s, want) {
		t.Fatalf("snippet = %#v", s)
	}
	if _, ok := highlight(Bigram, q, "没有命中"); ok {
		t.Fatal("highlighted text without a match")
	}
	// 前缀匹配的最后一个词标出整个词
	s, _ = highlight(Bigram, parseQuery(Bigram, "go datab"), "Go and Databases")
	if want := (Snippet{{Text: "Go", Mark: true}, {Text: " and "}, {Text: "Databases", Mark: true}}); !slices.Equal(s, want) {
		t.Fatalf("prefix snippet = %#v", s)
	}
	// 命中在结尾时向前补足长度
	text := strings.Repeat("字", 300) + "搜索"
	s, _ = highlight(Bigram, q, text)
	if n := len([]rune(s.String())); n != SnippetLength+1 || !strings.HasPrefix(s.String(), "…") {
		t.Fatalf("snippet %q has %d runes", s.String(), n)
	}
}

func TestMaxTerms(t *testing.T) {
	t.Parallel()
	type doc struct {
		Title string `search:"text,boost"`
		Body  string `search:"text"`
	}
	ix := Define[doc]("long")
	entries, err := ix.entries([]doc{{Title: "标题", Body: strings.Repeat("长文", MaxTerms)}})
	if err != nil {
		t.Fatal(err)
	}
	e := entries[0]
	if n := len(e.boost) + len(e.body); n != MaxTerms || len(e.boost) != 1 {
		t.Fatalf("indexed %d terms (%d boost)", n, len(e.boost))
	}
	// 正文只有“长文”“文长”两个词，每个词最多记录 maxPositions 个位置
	v := tsvector(e.boost, e.body)
	if n := strings.Count(v, "B"); n != 2*maxPositions {
		t.Fatalf("tsvector has %d body positions: %.200s", n, v)
	}
}

func TestMaterializedInQuerySQL(t *testing.T) {
	t.Parallel()
	type msgDoc struct {
		Tenant         string    `json:"tenant" search:"tenant"`
		ConversationID string    `json:"conversation_id" search:"filter"`
		Status         string    `json:"status" search:"filter"`
		Tags           []string  `json:"tags" search:"filter"`
		CreatedAt      time.Time `json:"created_at" search:"filter"`
		Body           string    `json:"body" search:"text"`
	}
	s, err := parseSchema(reflect.TypeFor[msgDoc]())
	if err != nil {
		t.Fatal(err)
	}
	subq := &bun.SelectQuery{}
	const from = "search_entries AS e"
	const tsq = "'879890':*"

	t.Run("collapsed same field", func(t *testing.T) {
		where, inQueries, err := buildWhere(s, "messages", "t1", true, tsq, InQuery("conversation_id", subq))
		if err != nil {
			t.Fatal(err)
		}
		if len(inQueries) != 1 {
			t.Fatalf("inQueries = %d, want 1", len(inQueries))
		}
		cte, sortCols, orderSQL, pOrderSQL := collapsedCTE(s, from, where, inQueries, "conversation_id", []Sort{Relevance(), Desc("created_at")}, true, tsq)
		got := cte.sql()
		for _, want := range []string{
			"WITH matched AS MATERIALIZED (",
			"JOIN search_values AS v0 ON v0.entry_id = e.id AND v0.field = ?",
			"e.tokens @@ ?::tsquery",
			"base AS (SELECT m.id, m.doc_key, m.position, m.f0 AS grp, m.score, vs0.value AS s0 FROM matched AS m LEFT JOIN search_values AS vs0 ON vs0.entry_id = m.id AND vs0.field = ? WHERE m.f0 IN (SELECT _v COLLATE \"C\" FROM (?) AS _q(_v)))",
		} {
			if !strings.Contains(got, want) {
				t.Errorf("SQL missing %q:\n%s", want, got)
			}
		}
		if strings.Contains(got, "EXISTS (SELECT 1 FROM search_values") {
			t.Errorf("SQL still has nested EXISTS:\n%s", got)
		}
		if strings.Count(got, "?") != len(cte.args) {
			t.Errorf("placeholder count %d != args %d", strings.Count(got, "?"), len(cte.args))
		}
		if !slices.Equal(sortCols, []string{"s0"}) || orderSQL != "score DESC, s0 DESC NULLS LAST, doc_key, position" || pOrderSQL != "p.score DESC, p.s0 DESC NULLS LAST, p.doc_key, p.position" {
			t.Errorf("sort=%v order=%q pOrder=%q", sortCols, orderSQL, pOrderSQL)
		}
	})

	t.Run("collapsed combined And", func(t *testing.T) {
		filter := And(InQuery("conversation_id", subq), Eq("status", "open"))
		where, inQueries, err := buildWhere(s, "messages", "t1", true, tsq, filter)
		if err != nil {
			t.Fatal(err)
		}
		if len(inQueries) != 1 {
			t.Fatalf("inQueries = %d, want 1", len(inQueries))
		}
		cte, _, _, _ := collapsedCTE(s, from, where, inQueries, "conversation_id", nil, true, tsq)
		got := cte.sql()
		matchedEnd := strings.Index(got, "), base AS (")
		if matchedEnd < 0 {
			t.Fatalf("missing matched/base boundary:\n%s", got)
		}
		matchedPart, basePart := got[:matchedEnd], got[matchedEnd:]
		if !strings.Contains(matchedPart, "EXISTS (SELECT 1 FROM search_values AS v WHERE v.entry_id = e.id AND v.field = ? AND v.value = ?)") {
			t.Errorf("Eq filter not inside matched:\n%s", matchedPart)
		}
		if !strings.Contains(basePart, `WHERE m.f0 IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v))`) {
			t.Errorf("InQuery not outside matched:\n%s", basePart)
		}
		if strings.Count(got, "?") != len(cte.args) {
			t.Errorf("placeholder count %d != args %d", strings.Count(got, "?"), len(cte.args))
		}
	})

	t.Run("uncollapsed single and skipCount", func(t *testing.T) {
		where, inQueries, err := buildWhere(s, "messages", "t1", true, tsq, InQuery("conversation_id", subq))
		if err != nil {
			t.Fatal(err)
		}
		withCount := flatMaterializedQuery(s, where, inQueries, []Sort{Desc("created_at")}, tsq, false, 20, 0)
		got := withCount.sql()
		for _, want := range []string{
			"WITH matched AS MATERIALIZED (",
			`WHERE m.f0 IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v))`,
			"COUNT(*) OVER () AS total_count",
			"FROM paged AS p JOIN search_entries AS e ON e.id = p.id ORDER BY p.s0 DESC NULLS LAST, p.score DESC, p.doc_key, p.position",
		} {
			if !strings.Contains(got, want) {
				t.Errorf("flat SQL missing %q:\n%s", want, got)
			}
		}
		if strings.Count(got, "?") != len(withCount.args) {
			t.Errorf("placeholder count %d != args %d", strings.Count(got, "?"), len(withCount.args))
		}

		skipCount := flatMaterializedQuery(s, where, inQueries, nil, tsq, true, 20, 0)
		if strings.Contains(skipCount.sql(), "total_count") {
			t.Errorf("skipCount SQL contains total_count:\n%s", skipCount.sql())
		}
		if strings.Count(skipCount.sql(), "?") != len(skipCount.args) {
			t.Errorf("placeholder count %d != args %d", strings.Count(skipCount.sql(), "?"), len(skipCount.args))
		}
	})

	t.Run("multi-valued InQuery", func(t *testing.T) {
		where, inQueries, err := buildWhere(s, "messages", "t1", true, tsq, InQuery("tags", subq))
		if err != nil {
			t.Fatal(err)
		}
		q := flatMaterializedQuery(s, where, inQueries, nil, tsq, false, 10, 0)
		got := q.sql()
		for _, want := range []string{
			"WITH matched AS MATERIALIZED (SELECT e.id, e.doc_key, e.position, ts_rank(e.tokens, ?::tsquery) AS score FROM search_entries AS e WHERE ",
			", mv0 AS MATERIALIZED (SELECT v.entry_id, v.value FROM matched AS m JOIN search_values AS v ON v.entry_id = m.id AND v.field = ?)",
			`WHERE m.id IN (SELECT mv0.entry_id FROM mv0 WHERE mv0.value IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v)))`,
		} {
			if !strings.Contains(got, want) {
				t.Errorf("multi-valued SQL missing %q:\n%s", want, got)
			}
		}
		if strings.Count(got, "?") != len(q.args) {
			t.Errorf("placeholder count %d != args %d", strings.Count(got, "?"), len(q.args))
		}
	})

	t.Run("Or and Not fallback", func(t *testing.T) {
		for name, f := range map[string]Filter{
			"or":  Or(InQuery("conversation_id", subq), Eq("status", "open")),
			"not": Not(InQuery("conversation_id", subq)),
		} {
			where, inQueries, err := buildWhere(s, "messages", "t1", true, tsq, f)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if len(inQueries) != 0 {
				t.Fatalf("%s: extracted %d inQueries, want 0", name, len(inQueries))
			}
			cte, _, _, _ := collapsedCTE(s, from, where, inQueries, "conversation_id", nil, true, tsq)
			if strings.Contains(cte.sql(), "MATERIALIZED") {
				t.Errorf("%s: unexpected MATERIALIZED:\n%s", name, cte.sql())
			}
		}
	})

	t.Run("text false stays unmaterialized", func(t *testing.T) {
		where, inQueries, err := buildWhere(s, "messages", "t1", false, "", InQuery("conversation_id", subq))
		if err != nil {
			t.Fatal(err)
		}
		if len(inQueries) != 0 {
			t.Fatalf("inQueries = %d, want 0", len(inQueries))
		}
		cte, _, _, _ := collapsedCTE(s, from, where, inQueries, "conversation_id", nil, false, "")
		if strings.Contains(cte.sql(), "MATERIALIZED") {
			t.Errorf("text=false unexpectedly materialized:\n%s", cte.sql())
		}
		if !strings.Contains(cte.sql(), `EXISTS (SELECT 1 FROM search_values AS v WHERE v.entry_id = e.id AND v.field = ? AND v.value IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v)))`) {
			t.Errorf("text=false missing standard InQuery:\n%s", cte.sql())
		}
	})
}
