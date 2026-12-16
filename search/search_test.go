package search_test

import (
	"context"
	"io/fs"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/runforyou-ai/tenon/database"
	"github.com/runforyou-ai/tenon/database/dbtest"
	"github.com/runforyou-ai/tenon/operation"
	"github.com/runforyou-ai/tenon/page"
	"github.com/runforyou-ai/tenon/queue"
	"github.com/runforyou-ai/tenon/queue/queuetest"
	"github.com/runforyou-ai/tenon/search"
)

type articleDoc struct {
	ID          string     `json:"id"`
	Tenant      string     `json:"tenant" search:"tenant"`
	Title       string     `json:"title" search:"text,boost"`
	Body        string     `json:"body" search:"text"`
	Tags        []string   `json:"tags" search:"filter"`
	Status      string     `json:"status" search:"filter"`
	Views       int        `json:"views" search:"filter"`
	PublishedAt *time.Time `json:"published_at" search:"filter"`
}

var articles = search.Define[articleDoc]("articles")

// source 是测试中的数据源：Load 返回 key 当前的文档。
type source struct {
	mu   sync.Mutex
	docs map[string][]articleDoc
}

func newSource() *source { return &source{docs: map[string][]articleDoc{}} }

func (s *source) set(key string, docs ...articleDoc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.docs[key] = docs
}

func (s *source) load(_ context.Context, _ bun.IDB, key string) ([]articleDoc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.docs[key], nil
}

// scan 按 key 的顺序返回 after 之后的 key，每次最多 2 个，让重建分成多批。
func (s *source) scan(_ context.Context, _ bun.IDB, after string, limit int) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for key := range s.docs {
		if key > after {
			out = append(out, key)
		}
	}
	slices.Sort(out)
	return out[:min(len(out), limit, 2)], nil
}

// migrations 合并队列、操作和搜索的迁移，按这个顺序排列版本号。
func migrations() []fs.FS {
	return []fs.FS{queue.Migrations(), operation.Migrations(), search.Migrations()}
}

// fixture 打开数据库，写入 docs（每个文档的 key 是它的 ID）并同步。
func fixture(t *testing.T, docs ...articleDoc) (*bun.DB, *source) {
	t.Helper()
	db := dbtest.Open(t, migrations()...)
	src := newSource()
	for _, d := range docs {
		src.set(d.ID, d)
		if err := articles.Refresh(context.Background(), db, src.load, d.ID); err != nil {
			t.Fatal(err)
		}
	}
	return db, src
}

func find(t *testing.T, db bun.IDB, q search.Query) *search.Result[articleDoc] {
	t.Helper()
	res, err := articles.Search(context.Background(), db, q)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func keys(res *search.Result[articleDoc]) []string {
	out := make([]string, len(res.Items))
	for i, h := range res.Items {
		out[i] = h.Key
	}
	return out
}

func sorted(s []string) []string {
	s = slices.Clone(s)
	slices.Sort(s)
	return s
}

func expectKeys(t *testing.T, res *search.Result[articleDoc], want ...string) {
	t.Helper()
	if got := keys(res); !slices.Equal(sorted(got), sorted(want)) {
		t.Fatalf("keys = %v, want %v", got, want)
	}
	if res.Total != int64(len(want)) {
		t.Fatalf("total = %d, want %d", res.Total, len(want))
	}
}

func TestText(t *testing.T) {
	t.Parallel()
	db, _ := fixture(t,
		articleDoc{ID: "1", Title: "全文搜索的设计方案", Body: "用 PostgreSQL 实现"},
		articleDoc{ID: "2", Title: "数据库设计", Body: "Database indexes and query plans"},
		articleDoc{ID: "3", Title: "Go 并发", Body: "goroutine 和 channel，ＡＢＣ全角"},
	)
	for _, c := range []struct {
		text string
		want []string
	}{
		{"搜索", []string{"1"}},
		{"设计", []string{"1", "2"}},
		{"设计方案", []string{"1"}},
		{"搜", []string{"1"}},        // 一个字按前缀命中“搜索”
		{"database", []string{"2"}}, // 不区分大小写
		{"datab", []string{"2"}},    // 最后一个词按前缀匹配
		{"datab plans", nil},        // 只有最后一个词按前缀匹配
		{"DataBase 设计", []string{"2"}},
		{"postgresql", []string{"1"}},
		{"abc", []string{"3"}}, // 全角转为半角
		{"并发 goroutine", []string{"3"}},
		{"搜索 goroutine", nil},
		{"不存在", nil},
		{"", []string{"1", "2", "3"}},   // 没有查询文本时列出所有文档
		{"！？", []string{"1", "2", "3"}}, // 没有切分出词，同上
	} {
		t.Run(c.text, func(t *testing.T) {
			expectKeys(t, find(t, db, search.Query{Text: c.text}), c.want...)
		})
	}
}

func TestBoostAndHighlights(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("前面的内容很长。", 30) + "这里提到了搜索引擎。" + strings.Repeat("后面的内容。", 30)
	db, _ := fixture(t,
		articleDoc{ID: "body", Title: "一篇文章", Body: long},
		articleDoc{ID: "title", Title: "搜索引擎入门", Body: "介绍倒排表"},
	)
	res := find(t, db, search.Query{Text: "搜索引擎"})
	if got := keys(res); !slices.Equal(got, []string{"title", "body"}) {
		t.Fatalf("order = %v, want the title match first", got)
	}
	if res.Items[0].Score <= res.Items[1].Score {
		t.Fatalf("scores = %v, %v", res.Items[0].Score, res.Items[1].Score)
	}

	title := res.Items[0].Highlights["title"]
	if want := (search.Snippet{{Text: "搜索引擎", Mark: true}, {Text: "入门"}}); !slices.Equal(title, want) {
		t.Fatalf("title highlight = %#v", title)
	}
	if _, ok := res.Items[0].Highlights["body"]; ok {
		t.Fatal("body without a match is highlighted")
	}
	body := res.Items[1].Highlights["body"]
	s := body.String()
	if !strings.HasPrefix(s, "…") || !strings.HasSuffix(s, "…") || !strings.Contains(s, "提到了搜索引擎") {
		t.Fatalf("body snippet = %q", s)
	}
	if n := len([]rune(s)); n > search.SnippetLength+2 {
		t.Fatalf("snippet has %d runes", n)
	}
	var marked []string
	for _, p := range body {
		if p.Mark {
			marked = append(marked, p.Text)
		}
	}
	if !slices.Equal(marked, []string{"搜索引擎"}) {
		t.Fatalf("marked = %q", marked)
	}
}

func TestFiltersSortAndFacets(t *testing.T) {
	t.Parallel()
	day := func(d int) *time.Time {
		t := time.Date(2026, 11, d, 8, 0, 0, 0, time.UTC)
		return &t
	}
	db, _ := fixture(t,
		articleDoc{ID: "a", Title: "Go 入门", Tags: []string{"go", "入门"}, Status: "published", Views: 120, PublishedAt: day(1)},
		articleDoc{ID: "b", Title: "Go 进阶", Tags: []string{"go"}, Status: "published", Views: -5, PublishedAt: day(3)},
		articleDoc{ID: "c", Title: "Rust 入门", Tags: []string{"rust", "入门"}, Status: "published", Views: 30, PublishedAt: day(2)},
		articleDoc{ID: "d", Title: "Go 草稿", Tags: []string{"go"}, Status: "draft", Views: 0},
	)
	for _, c := range []struct {
		name   string
		filter search.Filter
		want   []string
	}{
		{"eq", search.Eq("status", "draft"), []string{"d"}},
		{"multi-valued", search.Eq("tags", "入门"), []string{"a", "c"}},
		{"in", search.In("tags", "rust", "missing"), []string{"c"}},
		{"empty in", search.In[string]("tags"), nil},
		{"negative ints", search.Lt("views", 0), []string{"b"}},
		{"int range", search.And(search.Gte("views", int64(30)), search.Lte("views", 120)), []string{"a", "c"}},
		{"time", search.Gt("published_at", *day(1)), []string{"b", "c"}},
		{"or", search.Or(search.Eq("status", "draft"), search.Eq("tags", "rust")), []string{"c", "d"}},
		{"not", search.Not(search.Eq("tags", "go")), []string{"c"}},
		{"empty and", search.And(), []string{"a", "b", "c", "d"}},
		{"empty or", search.Or(), nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			expectKeys(t, find(t, db, search.Query{Filter: c.filter}), c.want...)
		})
	}
	t.Run("with text", func(t *testing.T) {
		expectKeys(t, find(t, db, search.Query{Text: "go", Filter: search.Eq("status", "published")}), "a", "b")
	})

	t.Run("sort", func(t *testing.T) {
		if got := keys(find(t, db, search.Query{Sort: []search.Sort{search.Desc("views")}})); !slices.Equal(got, []string{"a", "c", "d", "b"}) {
			t.Fatalf("views desc = %v", got)
		}
		// 没有值的排在最后，无论升序还是降序
		if got := keys(find(t, db, search.Query{Sort: []search.Sort{search.Asc("published_at")}})); !slices.Equal(got, []string{"a", "c", "b", "d"}) {
			t.Fatalf("published_at asc = %v", got)
		}
		if got := keys(find(t, db, search.Query{Sort: []search.Sort{search.Desc("published_at")}})); !slices.Equal(got, []string{"b", "c", "a", "d"}) {
			t.Fatalf("published_at desc = %v", got)
		}
	})

	t.Run("facets", func(t *testing.T) {
		res := find(t, db, search.Query{Filter: search.Eq("status", "published"), Facets: []string{"tags", "views"}})
		want := []search.FacetValue{{Value: "go", Count: 2}, {Value: "入门", Count: 2}, {Value: "rust", Count: 1}}
		if got := res.Facets["tags"]; !slices.Equal(got, want) {
			t.Fatalf("tags facet = %v", got)
		}
		if got := res.Facets["views"]; !slices.Equal(got, []search.FacetValue{{"-5", 1}, {"30", 1}, {"120", 1}}) {
			t.Fatalf("views facet = %v", got)
		}
		res = find(t, db, search.Query{Text: "入门", Facets: []string{"tags"}, FacetLimit: 1})
		if got := res.Facets["tags"]; !slices.Equal(got, []search.FacetValue{{"入门", 2}}) {
			t.Fatalf("limited facet = %v", got)
		}
	})

	t.Run("paging", func(t *testing.T) {
		res := find(t, db, search.Query{Page: page.OffsetParams{Page: 2, PerPage: 3}})
		if got := keys(res); !slices.Equal(got, []string{"d"}) || res.Total != 4 || res.LastPage() != 2 {
			t.Fatalf("page 2 = %v, total %d", got, res.Total)
		}
	})

	t.Run("skip count", func(t *testing.T) {
		res := find(t, db, search.Query{
			Text:      "go",
			Sort:      []search.Sort{search.Desc("views")},
			Page:      page.OffsetParams{Page: 1, PerPage: 2},
			SkipCount: true,
		})
		if got := keys(res); !slices.Equal(got, []string{"a", "d"}) || res.Total != 0 {
			t.Fatalf("skip count flat = %v, total %d", got, res.Total)
		}
		// 未折叠且无命中时 Total 为 0、Items 为空
		empty := find(t, db, search.Query{Text: "不存在的关键词"})
		if len(empty.Items) != 0 || empty.Total != 0 {
			t.Fatalf("empty flat = %+v", empty)
		}
	})

	t.Run("errors", func(t *testing.T) {
		for name, q := range map[string]search.Query{
			"unknown filter": {Filter: search.Eq("title", "x")},
			"wrong type":     {Filter: search.Eq("views", "many")},
			"sort by slice":  {Sort: []search.Sort{search.Asc("tags")}},
			"unknown facet":  {Facets: []string{"body"}},
			"nil filter":     {Filter: search.And(nil)},
		} {
			if _, err := articles.Search(context.Background(), db, q); err == nil {
				t.Errorf("%s: no error", name)
			}
		}
	})
}

func TestInQueryAndKeyInQuery(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db, _ := fixture(t,
		articleDoc{ID: "1", Status: "conv-a", Title: "订单物流查询"},
		articleDoc{ID: "2", Status: "conv-a", Title: "订单退款进度"},
		articleDoc{ID: "3", Status: "conv-b", Title: "订单物流异常"},
		articleDoc{ID: "4", Status: "conv-c", Title: "订单取消申请"},
	)
	// 建立一张业务表模拟同库权限过滤
	_, err := db.NewRaw(`CREATE TABLE test_groups (id text PRIMARY KEY, owner text NOT NULL)`).Exec(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.NewRaw(`INSERT INTO test_groups (id, owner) VALUES ('conv-a', 'alice'), ('conv-b', 'bob'), ('conv-c', 'alice')`).Exec(ctx)
	if err != nil {
		t.Fatal(err)
	}

	aliceGroups := db.NewSelect().Table("test_groups").Column("id").Where("owner = ?", "alice")
	expectKeys(t, find(t, db, search.Query{
		Text:   "订单",
		Filter: search.InQuery("status", aliceGroups),
	}), "1", "2", "4")

	// 与普通条件、Not 组合使用
	bobGroups := db.NewSelect().Table("test_groups").Column("id").Where("owner = ?", "bob")
	expectKeys(t, find(t, db, search.Query{
		Text:   "物流",
		Filter: search.Not(search.InQuery("status", bobGroups)),
	}), "1")

	// 空子查询结果返回空
	nobodyGroups := db.NewSelect().Table("test_groups").Column("id").Where("owner = ?", "charlie")
	expectKeys(t, find(t, db, search.Query{
		Text:   "订单",
		Filter: search.InQuery("status", nobodyGroups),
	}))

	// 按表达式列子查询过滤：验证子查询列经 _q(_v) 别名和 COLLATE "C" 统一后命中
	exprSubq := db.NewSelect().Table("test_groups").ColumnExpr("lower(id)").Where("owner = ?", "alice")
	expectKeys(t, find(t, db, search.Query{
		Text:   "订单",
		Filter: search.InQuery("status", exprSubq),
	}), "1", "2", "4")

	// 按 doc_key 子查询过滤
	keySubq := db.NewSelect().TableExpr("(VALUES ('1'), ('3')) AS k(id)").Column("id")
	expectKeys(t, find(t, db, search.Query{
		Text:   "订单",
		Filter: search.KeyInQuery(keySubq),
	}), "1", "3")

	t.Run("errors", func(t *testing.T) {
		validSubq := db.NewSelect().Table("test_groups").Column("id")
		for name, filter := range map[string]search.Filter{
			"nil inQuery":       search.InQuery("status", nil),
			"nil keyInQuery":    search.KeyInQuery(nil),
			"unknown field":     search.InQuery("missing", validSubq),
			"non-string filter": search.InQuery("views", validSubq),
		} {
			if _, err := articles.Search(ctx, db, search.Query{Filter: filter}); err == nil {
				t.Errorf("%s: no error", name)
			}
		}
	})
}

func TestInQueryMaterialized(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	day := func(d int) *time.Time {
		tm := time.Date(2026, 11, d, 8, 0, 0, 0, time.UTC)
		return &tm
	}
	type msgDoc struct {
		ID             string     `json:"id"`
		Tenant         string     `json:"tenant" search:"tenant"`
		ConversationID *string    `json:"conversation_id,omitempty" search:"filter"`
		Tag            string     `json:"tag" search:"filter"`
		Tags           []string   `json:"tags" search:"filter"`
		Title          string     `json:"title" search:"text,boost"`
		Body           string     `json:"body" search:"text"`
		CreatedAt      *time.Time `json:"created_at" search:"filter"`
	}
	msgs := search.Define[msgDoc]("mat_messages")
	db := dbtest.Open(t, migrations()...)
	c1, c2, c3, c4 := "conv-1", "conv-2", "conv-3", "conv-4"
	all := map[string][]msgDoc{
		"m1": {{ID: "m1", Tenant: "t1", ConversationID: &c1, Tag: "refund", Tags: []string{"vip", "urgent"}, Body: "订单 879890 申请退款", CreatedAt: day(1)}},
		"m2": {{ID: "m2", Tenant: "t1", ConversationID: &c1, Tag: "refund", Tags: []string{"vip", "refund"}, Title: "879890 退款进度", Body: "核实订单", CreatedAt: day(2)}},
		"m3": {{ID: "m3", Tenant: "t1", ConversationID: &c2, Tag: "order", Tags: []string{"vip", "urgent"}, Body: "订单 879890 物流异常", CreatedAt: day(3)}},
		"m4": {{ID: "m4", Tenant: "t1", ConversationID: &c3, Tag: "order", Tags: []string{"normal"}, Body: "订单 879890 催发货", CreatedAt: day(4)}},
		"m5": {{ID: "m5", Tenant: "t1", ConversationID: &c4, Tag: "order", Tags: []string{"vip"}, Body: "订单 879890 咨询", CreatedAt: day(5)}},
		// 无 conversation_id 的孤立文档
		"m6": {{ID: "m6", Tenant: "t1", Tag: "order", Tags: []string{"vip", "urgent"}, Body: "孤立消息 879890", CreatedAt: day(6)}},
	}
	load := func(_ context.Context, _ bun.IDB, key string) ([]msgDoc, error) { return all[key], nil }
	for k := range all {
		if err := msgs.Refresh(ctx, db, load, k); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.NewRaw(`CREATE TABLE allowed_convs (id text PRIMARY KEY, member text NOT NULL)`).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.NewRaw(`INSERT INTO allowed_convs (id, member) VALUES ('conv-1', 'alice'), ('conv-2', 'alice'), ('conv-3', 'alice'), ('conv-4', 'bob')`).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.NewRaw(`CREATE TABLE allowed_tags (name text PRIMARY KEY, grp text NOT NULL)`).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.NewRaw(`INSERT INTO allowed_tags (name, grp) VALUES ('vip', 'g1'), ('urgent', 'g1'), ('refund', 'g2')`).Exec(ctx); err != nil {
		t.Fatal(err)
	}

	aliceConvs := func() *bun.SelectQuery {
		return db.NewSelect().Table("allowed_convs").Column("id").Where("member = ?", "alice")
	}
	g1Tags := func() *bun.SelectQuery {
		return db.NewSelect().Table("allowed_tags").Column("name").Where("grp = ?", "g1")
	}
	g2Tags := func() *bun.SelectQuery {
		return db.NewSelect().Table("allowed_tags").Column("name").Where("grp = ?", "g2")
	}

	t.Run("collapsed same field paging skipCount facets", func(t *testing.T) {
		res, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("conversation_id", aliceConvs()),
			Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
			Facets:   []string{"tag"},
			Page:     page.OffsetParams{Page: 1, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		// alice 可见 conv-1(m2, group_count=2), conv-3(m4), conv-2(m3)；conv-4 和孤立 m6 被过滤
		if res.Total != 3 || len(res.Items) != 2 || res.Items[0].Key != "m2" || res.Items[0].GroupCount != 2 || res.Items[1].Key != "m4" {
			t.Fatalf("page1 = %+v", res)
		}
		wantFacets := []search.FacetValue{{Value: "order", Count: 2}, {Value: "refund", Count: 1}}
		if got := res.Facets["tag"]; !slices.Equal(got, wantFacets) {
			t.Fatalf("facets = %v, want %v", got, wantFacets)
		}

		// 第 2 页
		p2, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("conversation_id", aliceConvs()),
			Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
			Page:     page.OffsetParams{Page: 2, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		if p2.Total != 3 || len(p2.Items) != 1 || p2.Items[0].Key != "m3" {
			t.Fatalf("page2 = %+v", p2)
		}

		// 翻页越界回退统计 Total
		oor, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("conversation_id", aliceConvs()),
			Page:     page.OffsetParams{Page: 5, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		if oor.Total != 3 || len(oor.Items) != 0 {
			t.Fatalf("out of range = %+v", oor)
		}

		// SkipCount=true 且按折叠字段自身排序（复用 matched 中的列）
		skipRes, err := msgs.Search(ctx, db, search.Query{
			Text:      "879890",
			Tenant:    "t1",
			Collapse:  "conversation_id",
			Filter:    search.And(search.InQuery("conversation_id", aliceConvs()), search.Eq("tag", "order")),
			Sort:      []search.Sort{search.Asc("conversation_id")},
			SkipCount: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		if skipRes.Total != 0 || len(skipRes.Items) != 2 || skipRes.Items[0].Key != "m3" || skipRes.Items[1].Key != "m4" {
			t.Fatalf("skip+and+sort = %+v", skipRes)
		}
	})

	t.Run("collapsed different field preserves orphans", func(t *testing.T) {
		orderTag := db.NewSelect().TableExpr("(VALUES ('order')) AS t(v)").Column("v")
		res, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("tag", orderTag),
			Sort:     []search.Sort{search.Desc("created_at")},
		})
		if err != nil {
			t.Fatal(err)
		}
		// m6(orphan), m5(conv-4), m4(conv-3), m3(conv-2) 共 4 组
		if res.Total != 4 || len(res.Items) != 4 || res.Items[0].Key != "m6" {
			t.Fatalf("different field collapse = %+v", res)
		}
		// 越界回退统计同样保留孤立分组
		oor, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("tag", orderTag),
			Page:     page.OffsetParams{Page: 5, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		if oor.Total != 4 || len(oor.Items) != 0 {
			t.Fatalf("different field oor = %+v", oor)
		}
	})

	t.Run("collapsed by key", func(t *testing.T) {
		res, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: search.ByKey,
			Filter:   search.InQuery("conversation_id", aliceConvs()),
			Page:     page.OffsetParams{Page: 5, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		// alice 有 m1, m2, m3, m4 共 4 个不同 doc_key
		if res.Total != 4 || len(res.Items) != 0 {
			t.Fatalf("byKey oor = %+v", res)
		}
	})

	t.Run("uncollapsed paging skipCount sort facets", func(t *testing.T) {
		res, err := msgs.Search(ctx, db, search.Query{
			Text:   "879890",
			Tenant: "t1",
			Filter: search.InQuery("conversation_id", aliceConvs()),
			Sort:   []search.Sort{search.Relevance(), search.Desc("created_at")},
			Facets: []string{"tag"},
			Page:   page.OffsetParams{Page: 1, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		// 排序：m2(title boost), m4(day 4), m3(day 3), m1(day 1)
		if res.Total != 4 || len(res.Items) != 2 || res.Items[0].Key != "m2" || res.Items[1].Key != "m4" {
			t.Fatalf("flat page1 = %+v", res)
		}
		wantFacets := []search.FacetValue{{Value: "order", Count: 2}, {Value: "refund", Count: 2}}
		if got := res.Facets["tag"]; !slices.Equal(got, wantFacets) {
			t.Fatalf("flat facets = %v, want %v", got, wantFacets)
		}

		// 翻页越界回退统计 Total
		oor, err := msgs.Search(ctx, db, search.Query{
			Text:   "879890",
			Tenant: "t1",
			Filter: search.InQuery("conversation_id", aliceConvs()),
			Page:   page.OffsetParams{Page: 5, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		if oor.Total != 4 || len(oor.Items) != 0 {
			t.Fatalf("flat oor = %+v", oor)
		}

		// SkipCount=true 且按单值 InQuery 字段排序
		skipRes, err := msgs.Search(ctx, db, search.Query{
			Text:      "879890",
			Tenant:    "t1",
			Filter:    search.InQuery("conversation_id", aliceConvs()),
			Sort:      []search.Sort{search.Desc("conversation_id")},
			SkipCount: true,
			Page:      page.OffsetParams{Page: 1, PerPage: 2},
		})
		if err != nil {
			t.Fatal(err)
		}
		if skipRes.Total != 0 || len(skipRes.Items) != 2 || skipRes.Items[0].Key != "m4" || skipRes.Items[1].Key != "m3" {
			t.Fatalf("flat skip = %+v", skipRes)
		}
	})

	t.Run("multi-valued deduplication and combined InQuery", func(t *testing.T) {
		// m1, m3, m6 同时拥有 vip 和 urgent 两个命中的标签，每条文档只能出现一次
		flatRes, err := msgs.Search(ctx, db, search.Query{
			Text:   "879890",
			Tenant: "t1",
			Filter: search.InQuery("tags", g1Tags()),
			Sort:   []search.Sort{search.Desc("created_at")},
		})
		if err != nil {
			t.Fatal(err)
		}
		if flatRes.Total != 5 || len(flatRes.Items) != 5 {
			t.Fatalf("multi flat total=%d len=%d", flatRes.Total, len(flatRes.Items))
		}

		// 折叠后 conv-1 有 m1 和 m2（group_count 必须为 2，不能因为多标签翻倍）
		colRes, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.And(search.InQuery("conversation_id", aliceConvs()), search.InQuery("tags", g1Tags())),
			Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
		})
		if err != nil {
			t.Fatal(err)
		}
		// alice 可见且有 vip/urgent 标签的会话：conv-1(m2, group_count=2), conv-2(m3, group_count=1)
		if colRes.Total != 2 || len(colRes.Items) != 2 || colRes.Items[0].Key != "m2" || colRes.Items[0].GroupCount != 2 || colRes.Items[1].Key != "m3" || colRes.Items[1].GroupCount != 1 {
			t.Fatalf("multi+single collapsed = %+v", colRes)
		}

		// 同一多值字段上的两个 InQuery（交集语义：需同时有 g1 和 g2 中的标签 -> 仅 m2 满足）
		bothRes, err := msgs.Search(ctx, db, search.Query{
			Text:   "879890",
			Tenant: "t1",
			Filter: search.And(search.InQuery("tags", g1Tags()), search.InQuery("tags", g2Tags())),
		})
		if err != nil {
			t.Fatal(err)
		}
		if bothRes.Total != 1 || len(bothRes.Items) != 1 || bothRes.Items[0].Key != "m2" {
			t.Fatalf("two multi InQuery = %+v", bothRes)
		}
	})

	t.Run("or not and text false fallback", func(t *testing.T) {
		bobConvs := db.NewSelect().Table("allowed_convs").Column("id").Where("member = ?", "bob")
		orRes, err := msgs.Search(ctx, db, search.Query{
			Text:     "879890",
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.Or(search.InQuery("conversation_id", bobConvs), search.Eq("tag", "refund")),
		})
		if err != nil {
			t.Fatal(err)
		}
		// conv-1(refund) 和 conv-4(bob) 共 2 组
		if orRes.Total != 2 || len(orRes.Items) != 2 {
			t.Fatalf("or fallback = %+v", orRes)
		}

		noTextRes, err := msgs.Search(ctx, db, search.Query{
			Tenant:   "t1",
			Collapse: "conversation_id",
			Filter:   search.InQuery("conversation_id", aliceConvs()),
		})
		if err != nil {
			t.Fatal(err)
		}
		if noTextRes.Total != 3 || len(noTextRes.Items) != 3 {
			t.Fatalf("text false = %+v", noTextRes)
		}
	})
}

func TestRelevanceSort(t *testing.T) {
	t.Parallel()
	db, _ := fixture(t,
		articleDoc{ID: "a", Title: "其他标题", Body: "包含搜索关键词", Views: 500},
		articleDoc{ID: "b", Title: "搜索关键词", Body: "正文", Views: 10},
		articleDoc{ID: "c", Title: "搜索关键词", Body: "另一篇正文", Views: 80},
	)
	// 相关度优先，同分按 views 倒序：b、c 标题命中（分数相同），c 的 views 更高排第一，a 正文命中排最后
	res := find(t, db, search.Query{
		Text: "搜索",
		Sort: []search.Sort{search.Relevance(), search.Desc("views")},
	})
	if got := keys(res); !slices.Equal(got, []string{"c", "b", "a"}) {
		t.Fatalf("relevance+views order = %v, want [c b a]", got)
	}
	// 无查询文本时忽略 Relevance，退化为按 views 倒序
	resEmpty := find(t, db, search.Query{
		Sort: []search.Sort{search.Relevance(), search.Desc("views")},
	})
	if got := keys(resEmpty); !slices.Equal(got, []string{"a", "c", "b"}) {
		t.Fatalf("empty text order = %v, want [a c b]", got)
	}
}

func TestCollapse(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	day := func(d int) *time.Time {
		t := time.Date(2026, 11, d, 8, 0, 0, 0, time.UTC)
		return &t
	}
	type msgDoc struct {
		ID             string     `json:"id"`
		Tenant         string     `json:"tenant" search:"tenant"`
		ConversationID *string    `json:"conversation_id,omitempty" search:"filter"`
		Seq            int        `json:"seq" search:"filter"`
		Tag            string     `json:"tag" search:"filter"`
		Tags           []string   `json:"tags" search:"filter"`
		Title          string     `json:"title" search:"text,boost"`
		Body           string     `json:"body" search:"text"`
		CreatedAt      *time.Time `json:"created_at" search:"filter"`
	}
	msgs := search.Define[msgDoc]("messages")
	db := dbtest.Open(t, migrations()...)
	c1, c2, c3 := "conv-1", "conv-2", "conv-3"
	all := map[string][]msgDoc{
		"m1": {{ID: "m1", Tenant: "t1", ConversationID: &c1, Seq: 1, Tag: "refund", Body: "申请退款", CreatedAt: day(1)}},
		"m2": {{ID: "m2", Tenant: "t1", ConversationID: &c1, Seq: 2, Tag: "refund", Title: "退款进度", Body: "请帮我查一下", CreatedAt: day(2)}},
		"m3": {{ID: "m3", Tenant: "t1", ConversationID: &c2, Seq: 1, Tag: "order", Body: "退款什么时候到账", CreatedAt: day(3)}},
		"m4": {{ID: "m4", Tenant: "t1", ConversationID: &c3, Seq: 1, Tag: "order", Body: "退款说明", CreatedAt: day(4)}},
		// 没有 conversation_id 的两条文档各自独立，不能合并为同一组
		"m5": {{ID: "m5", Tenant: "t1", Seq: 1, Tag: "orphan", Body: "孤立消息一退款", CreatedAt: day(5)}},
		"m6": {{ID: "m6", Tenant: "t1", Seq: 2, Tag: "orphan", Body: "孤立消息二退款", CreatedAt: day(6)}},
	}
	load := func(_ context.Context, _ bun.IDB, key string) ([]msgDoc, error) { return all[key], nil }
	for k := range all {
		if err := msgs.Refresh(ctx, db, load, k); err != nil {
			t.Fatal(err)
		}
	}

	// 按 conversation_id 折叠：m2 标题命中分数最高排第一且 GroupCount=2；m5、m6 各自独立；分页与分面与折叠结果一致
	res, err := msgs.Search(ctx, db, search.Query{
		Text:     "退款",
		Tenant:   "t1",
		Collapse: "conversation_id",
		Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
		Facets:   []string{"tag"},
		Page:     page.OffsetParams{Page: 1, PerPage: 3},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 5 || len(res.Items) != 3 {
		t.Fatalf("total=%d, len=%d", res.Total, len(res.Items))
	}
	// conv-1 的代表是标题命中的 m2（group_count=2），随后按 created_at 倒序是 m6、m5
	if res.Items[0].Key != "m2" || res.Items[0].GroupCount != 2 || res.Items[0].Doc.Seq != 2 {
		t.Fatalf("first hit = %+v", res.Items[0])
	}
	if res.Items[1].Key != "m6" || res.Items[1].GroupCount != 1 || res.Items[2].Key != "m5" || res.Items[2].GroupCount != 1 {
		t.Fatalf("orphan hits = %+v, %+v", res.Items[1], res.Items[2])
	}
	// 分面按折叠后的 5 条代表文档统计：order=2, orphan=2, refund=1
	wantFacets := []search.FacetValue{{Value: "order", Count: 2}, {Value: "orphan", Count: 2}, {Value: "refund", Count: 1}}
	if got := res.Facets["tag"]; !slices.Equal(got, wantFacets) {
		t.Fatalf("collapsed facets = %v, want %v", got, wantFacets)
	}

	// 第 2 页：剩余 conv-3 (m4)、conv-2 (m3)
	page2, err := msgs.Search(ctx, db, search.Query{
		Text:     "退款",
		Tenant:   "t1",
		Collapse: "conversation_id",
		Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
		Page:     page.OffsetParams{Page: 2, PerPage: 3},
	})
	if err != nil {
		t.Fatal(err)
	}
	if page2.Total != 5 || len(page2.Items) != 2 || page2.Items[0].Key != "m4" || page2.Items[1].Key != "m3" {
		t.Fatalf("page2 = %+v", page2)
	}

	// 折叠翻页越界：当前页为空，回退统计返回准确 Total=5
	outOfRange, err := msgs.Search(ctx, db, search.Query{
		Text:     "退款",
		Tenant:   "t1",
		Collapse: "conversation_id",
		Sort:     []search.Sort{search.Relevance(), search.Desc("created_at")},
		Page:     page.OffsetParams{Page: 5, PerPage: 3},
	})
	if err != nil {
		t.Fatal(err)
	}
	if outOfRange.Total != 5 || len(outOfRange.Items) != 0 {
		t.Fatalf("outOfRange = %+v", outOfRange)
	}

	// 折叠第一页无命中：直接返回 Total=0
	noMatch, err := msgs.Search(ctx, db, search.Query{
		Text:     "完全不存在",
		Tenant:   "t1",
		Collapse: "conversation_id",
	})
	if err != nil {
		t.Fatal(err)
	}
	if noMatch.Total != 0 || len(noMatch.Items) != 0 {
		t.Fatalf("noMatch = %+v", noMatch)
	}

	// 折叠且 SkipCount=true：跳过总数统计，Total 为 0，结果与排序保持一致
	skipCountRes, err := msgs.Search(ctx, db, search.Query{
		Text:      "退款",
		Tenant:    "t1",
		Collapse:  "conversation_id",
		Sort:      []search.Sort{search.Relevance(), search.Desc("created_at")},
		Page:      page.OffsetParams{Page: 1, PerPage: 3},
		SkipCount: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if skipCountRes.Total != 0 || len(skipCountRes.Items) != 3 ||
		skipCountRes.Items[0].Key != "m2" || skipCountRes.Items[0].GroupCount != 2 ||
		skipCountRes.Items[1].Key != "m6" || skipCountRes.Items[2].Key != "m5" {
		t.Fatalf("skipCount collapsed = %+v", skipCountRes)
	}

	// 折叠并按同一字段排序：共用 LEFT JOIN 别名且带 NULLS LAST
	sameFieldRes, err := msgs.Search(ctx, db, search.Query{
		Tenant:   "t1",
		Collapse: "conversation_id",
		Sort:     []search.Sort{search.Asc("conversation_id")},
	})
	if err != nil {
		t.Fatal(err)
	}
	if sameFieldRes.Total != 5 || len(sameFieldRes.Items) != 5 {
		t.Fatalf("same field collapse+sort = %+v", sameFieldRes)
	}
	// 无 conversation_id 的 m5、m6 排在最后
	if sameFieldRes.Items[3].Key != "m5" || sameFieldRes.Items[4].Key != "m6" {
		t.Fatalf("nulls last collapsed order = [%s %s %s %s %s]",
			sameFieldRes.Items[0].Key, sameFieldRes.Items[1].Key, sameFieldRes.Items[2].Key, sameFieldRes.Items[3].Key, sameFieldRes.Items[4].Key)
	}

	// 按 ByKey 折叠一个 key 多个文档（如附件分段）
	all["doc-1"] = []msgDoc{
		{ID: "doc-1", Tenant: "t1", Body: "第一段提到部署"},
		{ID: "doc-1", Tenant: "t1", Title: "部署指南", Body: "第二段详细说明"},
		{ID: "doc-1", Tenant: "t1", Body: "第三段提到部署检查"},
	}
	if err := msgs.Refresh(ctx, db, load, "doc-1"); err != nil {
		t.Fatal(err)
	}
	byKeyRes, err := msgs.Search(ctx, db, search.Query{
		Text:     "部署",
		Tenant:   "t1",
		Collapse: search.ByKey,
	})
	if err != nil {
		t.Fatal(err)
	}
	if byKeyRes.Total != 1 || len(byKeyRes.Items) != 1 || byKeyRes.Items[0].GroupCount != 3 || byKeyRes.Items[0].Doc.Title != "部署指南" {
		t.Fatalf("by key collapse = %+v", byKeyRes)
	}

	// ByKey 折叠翻页越界回退计数
	byKeyOutOfRange, err := msgs.Search(ctx, db, search.Query{
		Text:     "部署",
		Tenant:   "t1",
		Collapse: search.ByKey,
		Page:     page.OffsetParams{Page: 2, PerPage: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	if byKeyOutOfRange.Total != 1 || len(byKeyOutOfRange.Items) != 0 {
		t.Fatalf("by key out of range = %+v", byKeyOutOfRange)
	}

	// 非法 Collapse 字段报错
	for _, field := range []string{"tags", "body", "missing"} {
		if _, err := msgs.Search(ctx, db, search.Query{Tenant: "t1", Collapse: field}); err == nil {
			t.Errorf("collapse by %q: no error", field)
		}
	}
}

func TestIndexHighlight(t *testing.T) {
	t.Parallel()
	s, ok := articles.Highlight("搜索", "这是全文搜索的摘要")
	want := search.Snippet{{Text: "这是全文"}, {Text: "搜索", Mark: true}, {Text: "的摘要"}}
	if !ok || !slices.Equal(s, want) {
		t.Fatalf("highlight = %#v, ok=%v", s, ok)
	}
	if _, ok := articles.Highlight("", "这是全文搜索"); ok {
		t.Fatal("empty query highlighted")
	}
	if _, ok := articles.Highlight("不存在", "这是全文搜索"); ok {
		t.Fatal("unmatched text highlighted")
	}
}

func TestTenants(t *testing.T) {
	t.Parallel()
	db, _ := fixture(t,
		articleDoc{ID: "1", Tenant: "acme", Title: "季度报告"},
		articleDoc{ID: "2", Tenant: "globex", Title: "季度报告"},
		articleDoc{ID: "3", Title: "平台公告"},
	)
	expectKeys(t, find(t, db, search.Query{Text: "报告", Tenant: "acme"}), "1")
	expectKeys(t, find(t, db, search.Query{Tenant: "globex"}), "2")
	expectKeys(t, find(t, db, search.Query{}), "3")

	type note struct {
		Text string `json:"text" search:"text"`
	}
	notes := search.Define[note]("notes")
	if _, err := notes.Search(context.Background(), db, search.Query{Tenant: "acme"}); err == nil {
		t.Fatal("tenant query on an index without a tenant field succeeded")
	}
}

func TestUpdateDeleteAndChunks(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db, src := fixture(t, articleDoc{ID: "1", Title: "旧标题", Tags: []string{"old"}})
	other := search.Define[articleDoc]("other")
	if err := other.Refresh(ctx, db, src.load, "1"); err != nil {
		t.Fatal(err)
	}

	src.set("1", articleDoc{ID: "1", Title: "新标题", Tags: []string{"new"}})
	if err := articles.Refresh(ctx, db, src.load, "1"); err != nil {
		t.Fatal(err)
	}
	expectKeys(t, find(t, db, search.Query{Text: "旧标题"}))
	expectKeys(t, find(t, db, search.Query{Text: "新标题"}), "1")
	expectKeys(t, find(t, db, search.Query{Filter: search.Eq("tags", "old")}))

	// 一个 key 多个文档，例如附件的分段
	src.set("file", articleDoc{ID: "file", Body: "第一段讲安装"}, articleDoc{ID: "file", Body: "第二段讲配置"}, articleDoc{ID: "file", Body: "第三段讲安装后的检查"})
	if err := articles.Refresh(ctx, db, src.load, "file"); err != nil {
		t.Fatal(err)
	}
	res := find(t, db, search.Query{Text: "安装"})
	if got := keys(res); !slices.Equal(got, []string{"file", "file"}) {
		t.Fatalf("chunks = %v", got)
	}

	src.set("1")
	src.set("file", articleDoc{ID: "file", Body: "只剩一段"})
	if err := articles.Refresh(ctx, db, src.load, "1", "file"); err != nil {
		t.Fatal(err)
	}
	expectKeys(t, find(t, db, search.Query{}), "file")
	expectKeys(t, find(t, db, search.Query{Text: "安装"}))

	// 其他索引中同一个 key 保持原样
	res2, err := other.Search(ctx, db, search.Query{Text: "旧标题"})
	if err != nil || res2.Total != 1 {
		t.Fatalf("other index = %+v, %v", res2, err)
	}
	// 旧的过滤值都已删除：other 中的 1 有 tags、status、views，file 有 status、views
	var n int
	if err := db.NewRaw("SELECT COUNT(*) FROM search_values").Scan(ctx, &n); err != nil || n != 5 {
		t.Fatalf("search_values rows = %d, %v", n, err)
	}
}

func TestInvalidDocuments(t *testing.T) {
	t.Parallel()
	db, src := fixture(t)
	if err := articles.Refresh(context.Background(), db, src.load, ""); err == nil {
		t.Fatal("refresh of an empty key succeeded")
	}
	expectKeys(t, find(t, db, search.Query{}))
}

// runWorker 在后台运行一个处理 db 中任务的 worker，测试结束时停止它。register 注册处理函数。
func runWorker(t *testing.T, db *bun.DB, register func(w *queue.Worker)) {
	t.Helper()
	cfg := queuetest.Config(t)
	w := queue.NewWorker(db, queuetest.Conn(t), cfg, queue.WithLogger(slog.New(slog.DiscardHandler)))
	register(w)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- w.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		<-done
	})
}

func TestSyncThroughQueue(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db, src := fixture(t)
	src.set("1", articleDoc{ID: "1", Title: "队列同步"})
	src.set("2", articleDoc{ID: "2", Title: "回滚的修改"})

	err := database.RunInTx(ctx, db, nil, func(ctx context.Context, tx database.Tx) error {
		return articles.Sync(ctx, tx, "1", "1", "1")
	})
	if err != nil {
		t.Fatal(err)
	}
	if jobs := queuetest.Pending(t, db, queue.Topic[string]("search.sync.articles")); len(jobs) != 3 {
		t.Fatalf("queued jobs = %v", jobs)
	}
	rollback := database.RunInTx(ctx, db, nil, func(ctx context.Context, tx database.Tx) error {
		if err := articles.Sync(ctx, tx, "2"); err != nil {
			return err
		}
		return context.Canceled
	})
	if rollback == nil {
		t.Fatal("rollback returned nil")
	}

	runWorker(t, db, func(w *queue.Worker) { articles.Handle(w, db, src.load, src.scan) })
	deadline := time.Now().Add(10 * time.Second)
	for find(t, db, search.Query{}).Total == 0 {
		if time.Now().After(deadline) {
			t.Fatal("document was not synced")
		}
		time.Sleep(20 * time.Millisecond)
	}
	expectKeys(t, find(t, db, search.Query{}), "1")
}

func TestConcurrentRefresh(t *testing.T) {
	t.Parallel()
	db, src := fixture(t)
	src.set("1", articleDoc{ID: "1", Title: "并发", Tags: []string{"a", "b"}}, articleDoc{ID: "1", Title: "同步"})
	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for i := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			key := "1"
			if i%2 == 1 {
				key = "2"
				src.set("2", articleDoc{ID: "2", Title: "另一个"})
			}
			errs <- articles.Refresh(context.Background(), db, src.load, key)
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := find(t, db, search.Query{}).Total; got != 3 {
		t.Fatalf("total = %d, want 3", got)
	}
}

func TestDefinePanics(t *testing.T) {
	t.Parallel()
	for name, define := range map[string]func(){
		"bad name": func() { search.Define[articleDoc]("Bad Name") },
		"no text": func() {
			search.Define[struct {
				A string `search:"filter"`
			}]("x")
		},
		"unknown tag": func() {
			search.Define[struct {
				A string `search:"text,weight=3"`
			}]("x")
		},
		"bad filter type": func() {
			search.Define[struct {
				A string         `search:"text"`
				B map[string]int `search:"filter"`
			}]("x")
		},
		"json dash": func() {
			search.Define[struct {
				A string `json:"-" search:"text"`
			}]("x")
		},
		"duplicate name": func() {
			search.Define[struct {
				A string `json:"B" search:"text"`
				B string `search:"filter"`
			}]("x")
		},
	} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Fatal("no panic")
				}
			}()
			define()
		})
	}
}
