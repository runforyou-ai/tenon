package search

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"

	"github.com/cockroachdb/errors"
	"github.com/uptrace/bun"

	"github.com/runforyou-ai/tenon/page"
)

// DefaultPerPage 是 Query.Page.PerPage 不大于 0 时每页的条数。
const DefaultPerPage = 20

// DefaultFacetLimit 是 Query.FacetLimit 不大于 0 时每个分面最多返回的值的个数。
const DefaultFacetLimit = 20

// ByKey 用于 Query.Collapse，按文档的 key 折叠结果，适合一个 key 对应多个分段的索引。
const ByKey = "$key"

// Query 是一次搜索的条件。
type Query struct {
	Text       string            // 用户输入的查询文本，切分出的每个词都要出现在文档中，最后一个词按前缀匹配（输入到一半也能搜到）。为空或者没有切分出词时不按文本过滤，相当于列出符合 Filter 的所有文档。
	Tenant     string            // 查询的租户，"" 为平台本身。文档类型有 tenant 字段时总是只查询这个租户的文档；没有 tenant 字段时必须为空。
	Filter     Filter            // nil 时不过滤
	Sort       []Sort            // 为空时有查询文本的按相关度排序，否则按 key 排序；可用 Relevance 指定相关度在排序中的位置
	Collapse   string            // 按指定字段把结果折叠为每组一条：ByKey 按文档 key 折叠，单值 filter 字段名按该字段的值折叠，留空不折叠
	Facets     []string          // 统计这些过滤字段在结果中各个值的文档数
	FacetLimit int               // 每个分面最多返回的值的个数，按文档数从多到少；不大于 0 时为 DefaultFacetLimit。
	Page       page.OffsetParams // 分页参数，零值为第 1 页、每页 DefaultPerPage 条。
	SkipCount  bool              // 为 true 时跳过总数统计，Result.Total 为 0
}

// Hit 是一条搜索结果。
type Hit[D any] struct {
	Key        string             `json:"key"`                   // 文档所属的 key，即 Sync 时传入的 key
	Doc        D                  `json:"doc"`                   // 同步时保存的文档
	Score      float64            `json:"score"`                 // 相关度，越大越相关；不同数据库的计算方法不同，只用于比较同一次查询的结果
	GroupCount int                `json:"group_count,omitempty"` // 启用 Query.Collapse 时，这一组命中的文档总数；未折叠时为 0
	Highlights map[string]Snippet `json:"highlights,omitempty"`  // 命中查询的文本字段的摘要，按字段的 JSON 名称索引；没有查询文本时为空。
}

// Result 是一页搜索结果。
type Result[D any] struct {
	page.Offset[Hit[D]]
	Facets map[string][]FacetValue `json:"facets,omitempty"` // 按 Query.Facets 中的字段名索引
}

// FacetValue 是一个分面值和结果中带有这个值的文档数。
type FacetValue struct {
	Value string `json:"value"` // 数字、时间转换为文字，例如 42、2026-11-12T08:00:00Z
	Count int    `json:"count"`
}

// Sort 是一个排序条件，用 Asc、Desc 或 Relevance 创建。
type Sort struct {
	Field     string
	Desc      bool
	relevance bool
}

// Asc 按过滤字段 field 从小到大排序，没有值的排在最后。field 是单值字段。
func Asc(field string) Sort { return Sort{Field: field} }

// Desc 按过滤字段 field 从大到小排序，没有值的排在最后。field 是单值字段。
func Desc(field string) Sort { return Sort{Field: field, Desc: true} }

// Relevance 按全文检索的相关度从高到低排序；没有查询文本时忽略。
func Relevance() Sort { return Sort{Desc: true, relevance: true} }

// Search 在 db 中查询 ix，返回 q.Page 指定的一页结果。
func (ix *Index[D]) Search(ctx context.Context, db bun.IDB, q Query) (*Result[D], error) {
	if ix.schema.tenant == nil && q.Tenant != "" {
		return nil, errors.Newf("search: index %s has no tenant field", ix.name)
	}
	if q.Collapse != "" && q.Collapse != ByKey {
		f := ix.schema.filters[q.Collapse]
		if f == nil || f.multi {
			return nil, errors.Newf("search: cannot collapse by %q: not a single-valued filter field", q.Collapse)
		}
	}
	for _, s := range q.Sort {
		if s.relevance {
			continue
		}
		f := ix.schema.filters[s.Field]
		if f == nil || f.multi {
			return nil, errors.Newf("search: cannot sort by %q: not a single-valued filter field", s.Field)
		}
	}
	p := q.Page
	if p.Page < 1 {
		p.Page = 1
	}
	if p.PerPage < 1 {
		p.PerPage = DefaultPerPage
	}
	terms := parseQuery(ix.tok, q.Text)
	text := len(terms.terms) > 0

	var tsq string
	if text {
		tsq = tsquery(terms)
	}
	where, inQueries, err := buildWhere(ix.schema, ix.name, q.Tenant, text, tsq, q.Filter)
	if err != nil {
		return nil, err
	}
	const from = "search_entries AS e"

	type hitRow struct {
		DocKey     string  `bun:"doc_key"`
		Doc        string  `bun:"doc"`
		Score      float64 `bun:"score"`       // 没有查询文本时不查询，为 0
		GroupCount int     `bun:"group_count"` // 未折叠时不查询，为 0
		TotalCount int64   `bun:"total_count"` // 窗口函数统计的总数
	}
	var total int64
	var rows []hitRow
	if q.Collapse == "" {
		if len(inQueries) > 0 {
			query := flatMaterializedQuery(ix.schema, where, inQueries, q.Sort, tsq, q.SkipCount, p.Limit(), p.Offset())
			if err := db.NewRaw(query.sql(), query.args...).Scan(ctx, &rows); err != nil {
				return nil, errors.Wrap(err, "search: query")
			}
			if !q.SkipCount {
				switch {
				case len(rows) > 0:
					total = rows[0].TotalCount
				case p.Offset() > 0:
					if err := countFlatMaterialized(ctx, db, ix.schema, where, inQueries, &total); err != nil {
						return nil, errors.Wrap(err, "search: count")
					}
				}
			}
		} else {
			if !q.SkipCount {
				if err := db.NewRaw("SELECT COUNT(*) FROM "+from+" WHERE "+where.sql(), where.args...).Scan(ctx, &total); err != nil {
					return nil, errors.Wrap(err, "search: count")
				}
			}
			if q.SkipCount || total > 0 {
				columns, scoreArgs := "e.doc_key, e.doc", []any(nil)
				if text {
					columns, scoreArgs = columns+", ts_rank(e.tokens, ?::tsquery) AS score", []any{tsq}
				}
				order := flatOrder(q.Sort, text)
				args := append(append(append(scoreArgs, where.args...), order.args...), p.Limit(), p.Offset())
				err := db.NewRaw("SELECT "+columns+" FROM "+from+" WHERE "+where.sql()+
					" ORDER BY "+order.sql()+" LIMIT ? OFFSET ?", args...).Scan(ctx, &rows)
				if err != nil {
					return nil, errors.Wrap(err, "search: query")
				}
			}
		}
	} else {
		cte, orderCols, orderSQL, pOrderSQL := collapsedCTE(ix.schema, from, where, inQueries, q.Collapse, q.Sort, text, tsq)
		pagedCols := "id, doc_key, position, group_count"
		selectCols := "p.doc_key, e.doc, p.group_count"
		if text {
			pagedCols += ", score"
			selectCols += ", p.score"
		}
		for _, col := range orderCols {
			pagedCols += ", " + col
		}
		if !q.SkipCount {
			pagedCols += ", COUNT(*) OVER () AS total_count"
			selectCols += ", p.total_count"
		}
		args := append(append([]any(nil), cte.args...), p.Limit(), p.Offset())
		querySQL := cte.sql() +
			", paged AS (SELECT " + pagedCols + " FROM ranked WHERE rn = 1 ORDER BY " + orderSQL + " LIMIT ? OFFSET ?)" +
			" SELECT " + selectCols + " FROM paged AS p JOIN search_entries AS e ON e.id = p.id ORDER BY " + pOrderSQL
		if err := db.NewRaw(querySQL, args...).Scan(ctx, &rows); err != nil {
			return nil, errors.Wrap(err, "search: query")
		}
		if !q.SkipCount {
			switch {
			case len(rows) > 0:
				total = rows[0].TotalCount
			case p.Offset() > 0:
				if err := countCollapsed(ctx, db, ix.schema, from, where, inQueries, q.Collapse, &total); err != nil {
					return nil, errors.Wrap(err, "search: count")
				}
			}
		}
	}

	hits := make([]Hit[D], len(rows))
	for i, r := range rows {
		h := Hit[D]{Key: r.DocKey, Score: r.Score, GroupCount: r.GroupCount}
		if err := json.Unmarshal([]byte(r.Doc), &h.Doc); err != nil {
			return nil, errors.Wrapf(err, "search: decode %s document %q", ix.name, r.DocKey)
		}
		if text {
			h.Highlights = ix.highlights(terms, h.Doc)
		}
		hits[i] = h
	}
	res := &Result[D]{Offset: page.NewOffset(hits, p, total)}
	if len(q.Facets) > 0 {
		var err error
		if res.Facets, err = ix.facets(ctx, db, q, from, where, inQueries, text, tsq); err != nil {
			return nil, err
		}
	}
	return res, nil
}

// buildWhere 构造 search_entries 的基础 WHERE 条件。
// 在全文检索（text 为 true）时把顶层合取中的 InQuery 拆分到返回值，供物化 CTE 在全文命中集外层执行子查询过滤。
func buildWhere(s *schema, indexName, tenant string, text bool, tsq string, filter Filter) (sqlExpr, []inQuery, error) {
	var where sqlExpr
	// 只查询 search_indexes 中记录的版本，没有记录时为 1，见 versions.go
	where.add("e.index_name = ? AND e.version = COALESCE((SELECT i.version FROM search_indexes AS i WHERE i.name = ?), 1)"+
		" AND e.tenant = ?", indexName, indexName, tenant)
	if text {
		where.add(" AND e.tokens @@ ?::tsquery", tsq)
	}
	if filter == nil {
		return where, nil, nil
	}
	if text {
		inQueries, rest, err := splitTopInQueries(s, filter)
		if err != nil {
			return sqlExpr{}, nil, err
		}
		if len(inQueries) > 0 {
			for _, rf := range rest {
				where.add(" AND ")
				if err := rf.build(s, &where); err != nil {
					return sqlExpr{}, nil, err
				}
			}
			return where, inQueries, nil
		}
	}
	where.add(" AND ")
	if err := filter.build(s, &where); err != nil {
		return sqlExpr{}, nil, err
	}
	return where, nil, nil
}

// matchedCTE 是全文检索与顶层 InQuery 拆分后的物化 CTE 定义。
type matchedCTE struct {
	cte       sqlExpr           // WITH matched AS MATERIALIZED (...) 及多值字段辅助物化 CTE
	pred      sqlExpr           // 作用于 matched AS m 的 InQuery 过滤条件
	singleCol map[string]string // 单值 InQuery 字段名到 matched 列名的映射
}

// buildMatchedCTE 构造把全文命中集物化的 CTE，以及在外层执行的 InQuery 过滤条件。
// 单值 InQuery 字段在 matched 内直接按主键关联 search_values；多值字段经独立的物化 CTE 取出命中文档的值，保持每个 entry_id 最多返回一行。
func buildMatchedCTE(s *schema, where sqlExpr, inQueries []inQuery, needScore bool, tsq string) matchedCTE {
	singleCol := map[string]string{}
	var singleFields []string
	multiCTE := map[string]string{}
	var multiFields []string
	for _, iq := range inQueries {
		f := s.filters[iq.field]
		if f.multi {
			if _, ok := multiCTE[iq.field]; !ok {
				multiCTE[iq.field] = fmt.Sprintf("mv%d", len(multiFields))
				multiFields = append(multiFields, iq.field)
			}
		} else {
			if _, ok := singleCol[iq.field]; !ok {
				singleCol[iq.field] = fmt.Sprintf("f%d", len(singleFields))
				singleFields = append(singleFields, iq.field)
			}
		}
	}

	var cte sqlExpr
	cte.add("WITH matched AS MATERIALIZED (SELECT e.id, e.doc_key, e.position")
	if needScore {
		cte.add(", ts_rank(e.tokens, ?::tsquery) AS score", tsq)
	}
	for i, field := range singleFields {
		cte.add(fmt.Sprintf(", v%d.value AS %s", i, singleCol[field]))
	}
	cte.add(" FROM search_entries AS e")
	for i, field := range singleFields {
		cte.add(fmt.Sprintf(" JOIN search_values AS v%d ON v%d.entry_id = e.id AND v%d.field = ?", i, i, i), field)
	}
	cte.add(" WHERE ")
	cte.addExpr(where)
	cte.add(")")
	for _, field := range multiFields {
		name := multiCTE[field]
		cte.add(", "+name+" AS MATERIALIZED (SELECT v.entry_id, v.value FROM matched AS m JOIN search_values AS v ON v.entry_id = m.id AND v.field = ?)", field)
	}

	var pred sqlExpr
	for i, iq := range inQueries {
		if i > 0 {
			pred.add(" AND ")
		}
		if col, ok := singleCol[iq.field]; ok {
			pred.add(`m.`+col+` IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v))`, iq.subq)
		} else {
			name := multiCTE[iq.field]
			pred.add(`m.id IN (SELECT `+name+`.entry_id FROM `+name+` WHERE `+name+`.value IN (SELECT _v COLLATE "C" FROM (?) AS _q(_v)))`, iq.subq)
		}
	}
	return matchedCTE{cte: cte, pred: pred, singleCol: singleCol}
}

// flatMaterializedQuery 构造未折叠全文查询存在顶层 InQuery 时的物化查询 SQL。
func flatMaterializedQuery(s *schema, where sqlExpr, inQueries []inQuery, sorts []Sort, tsq string, skipCount bool, limit, offset int64) sqlExpr {
	mat := buildMatchedCTE(s, where, inQueries, true, tsq)
	var joins sqlExpr
	joined := map[string]string{}
	joinField := func(field string) string {
		if alias, ok := joined[field]; ok {
			return alias
		}
		alias := fmt.Sprintf("vs%d", len(joined))
		joined[field] = alias
		joins.add(" LEFT JOIN search_values AS "+alias+" ON "+alias+".entry_id = m.id AND "+alias+".field = ?", field)
		return alias
	}

	var q sqlExpr
	q.addExpr(mat.cte)
	q.add(", filtered AS (SELECT m.id, m.doc_key, m.position, m.score")
	var orderParts []string
	var sortCols []string
	hasRelevance := false
	sortIdx := 0
	for _, srt := range sorts {
		if srt.relevance {
			hasRelevance = true
			orderParts = append(orderParts, "score DESC")
			continue
		}
		col := fmt.Sprintf("s%d", sortIdx)
		sortIdx++
		if mc, ok := mat.singleCol[srt.Field]; ok {
			q.add(", m." + mc + " AS " + col)
		} else {
			alias := joinField(srt.Field)
			q.add(", " + alias + ".value AS " + col)
		}
		sortCols = append(sortCols, col)
		dir := "ASC"
		if srt.Desc {
			dir = "DESC"
		}
		orderParts = append(orderParts, col+" "+dir+" NULLS LAST")
	}
	if !hasRelevance {
		orderParts = append(orderParts, "score DESC")
	}
	orderParts = append(orderParts, "doc_key", "position")
	orderSQL := strings.Join(orderParts, ", ")
	pOrderParts := make([]string, len(orderParts))
	for i, part := range orderParts {
		pOrderParts[i] = "p." + part
	}
	pOrderSQL := strings.Join(pOrderParts, ", ")

	q.add(" FROM matched AS m")
	q.addExpr(joins)
	q.add(" WHERE ")
	q.addExpr(mat.pred)
	q.add("), paged AS (SELECT id, doc_key, position, score")
	for _, col := range sortCols {
		q.add(", " + col)
	}
	if !skipCount {
		q.add(", COUNT(*) OVER () AS total_count")
	}
	q.add(" FROM filtered ORDER BY "+orderSQL+" LIMIT ? OFFSET ?)", limit, offset)
	if skipCount {
		q.add(" SELECT p.doc_key, e.doc, p.score FROM paged AS p JOIN search_entries AS e ON e.id = p.id ORDER BY " + pOrderSQL)
	} else {
		q.add(" SELECT p.doc_key, e.doc, p.score, p.total_count FROM paged AS p JOIN search_entries AS e ON e.id = p.id ORDER BY " + pOrderSQL)
	}
	return q
}

// countFlatMaterialized 统计未折叠物化查询的总数，用于翻页越界且需要总数时的回退查询。
func countFlatMaterialized(ctx context.Context, db bun.IDB, s *schema, where sqlExpr, inQueries []inQuery, total *int64) error {
	mat := buildMatchedCTE(s, where, inQueries, false, "")
	var q sqlExpr
	q.addExpr(mat.cte)
	q.add(" SELECT COUNT(*) FROM matched AS m WHERE ")
	q.addExpr(mat.pred)
	return db.NewRaw(q.sql(), q.args...).Scan(ctx, total)
}

// flatOrder 构造未折叠查询的 ORDER BY 表达式：保留 Relevance 的位置，未指定 Relevance 时在有查询文本时附在末尾。
func flatOrder(sorts []Sort, text bool) sqlExpr {
	var order sqlExpr
	hasRelevance := false
	for _, s := range sorts {
		if s.relevance {
			hasRelevance = true
			if text {
				order.add("score DESC, ")
			}
			continue
		}
		value := "(SELECT v.value FROM search_values AS v WHERE v.entry_id = e.id AND v.field = ?)"
		dir := "ASC"
		if s.Desc {
			dir = "DESC"
		}
		order.add(value+" "+dir+" NULLS LAST, ", s.Field)
	}
	if text && !hasRelevance {
		order.add("score DESC, ")
	}
	order.add("e.doc_key, e.position")
	return order
}

// countCollapsed 统计折叠后的分组总数，用于翻页越界且需要总数时的回退查询。
func countCollapsed(ctx context.Context, db bun.IDB, s *schema, from string, where sqlExpr, inQueries []inQuery, field string, total *int64) error {
	if len(inQueries) > 0 {
		mat := buildMatchedCTE(s, where, inQueries, false, "")
		var q sqlExpr
		q.addExpr(mat.cte)
		switch {
		case field == ByKey:
			q.add(" SELECT COUNT(DISTINCT m.doc_key) FROM matched AS m WHERE ")
		case mat.singleCol[field] != "":
			q.add(" SELECT COUNT(DISTINCT m." + mat.singleCol[field] + ") FROM matched AS m WHERE ")
		default:
			q.add(" SELECT COUNT(DISTINCT COALESCE('v:' || vc.value, 'n:' || m.id::text)) FROM matched AS m"+
				" LEFT JOIN search_values AS vc ON vc.entry_id = m.id AND vc.field = ? WHERE ", field)
		}
		q.addExpr(mat.pred)
		return db.NewRaw(q.sql(), q.args...).Scan(ctx, total)
	}
	if field == ByKey {
		return db.NewRaw("SELECT COUNT(DISTINCT e.doc_key) FROM "+from+" WHERE "+where.sql(), where.args...).Scan(ctx, total)
	}
	args := append([]any{field}, where.args...)
	return db.NewRaw(
		"SELECT COUNT(DISTINCT COALESCE('v:' || vc.value, 'n:' || e.id::text)) FROM "+from+
			" LEFT JOIN search_values AS vc ON vc.entry_id = e.id AND vc.field = ? WHERE "+where.sql(),
		args...,
	).Scan(ctx, total)
}

// collapsedCTE 构造折叠查询用的 WITH ... base, ranked 语句、排序列名，以及供窗口和外层延迟回表共用的 ORDER BY 片段。
// 存在顶层 InQuery 且启用全文检索时，先经 matched 物化全文命中集再在外层过滤；其余路径直接查询 search_entries。
func collapsedCTE(s *schema, from string, where sqlExpr, inQueries []inQuery, collapse string, sorts []Sort, text bool, tsq string) (sqlExpr, []string, string, string) {
	var cte sqlExpr
	entryAlias := "e"
	fromClause := from
	joinPrefix := "v"
	baseWhere := where
	var singleCol map[string]string
	if len(inQueries) > 0 {
		mat := buildMatchedCTE(s, where, inQueries, text, tsq)
		cte.addExpr(mat.cte)
		cte.add(", base AS (SELECT ")
		entryAlias = "m"
		fromClause = "matched AS m"
		joinPrefix = "vs"
		baseWhere = mat.pred
		singleCol = mat.singleCol
	} else {
		cte.add("WITH base AS (SELECT ")
	}

	var joins sqlExpr
	joined := map[string]string{}
	joinField := func(field string) string {
		if alias, ok := joined[field]; ok {
			return alias
		}
		alias := fmt.Sprintf("%s%d", joinPrefix, len(joined))
		joined[field] = alias
		joins.add(" LEFT JOIN search_values AS "+alias+" ON "+alias+".entry_id = "+entryAlias+".id AND "+alias+".field = ?", field)
		return alias
	}

	grpExpr := entryAlias + ".doc_key"
	if collapse != ByKey {
		if col, ok := singleCol[collapse]; ok {
			grpExpr = entryAlias + "." + col
		} else {
			alias := joinField(collapse)
			grpExpr = "COALESCE('v:' || " + alias + ".value, 'n:' || " + entryAlias + ".id::text)"
		}
	}

	cte.add(entryAlias + ".id, " + entryAlias + ".doc_key, " + entryAlias + ".position, " + grpExpr + " AS grp")
	if text {
		if len(inQueries) > 0 {
			cte.add(", m.score")
		} else {
			cte.add(", ts_rank(e.tokens, ?::tsquery) AS score", tsq)
		}
	}
	var orderParts []string
	var sortCols []string
	hasRelevance := false
	sortIdx := 0
	for _, srt := range sorts {
		if srt.relevance {
			hasRelevance = true
			if text {
				orderParts = append(orderParts, "score DESC")
			}
			continue
		}
		col := fmt.Sprintf("s%d", sortIdx)
		sortIdx++
		if mc, ok := singleCol[srt.Field]; ok {
			cte.add(", " + entryAlias + "." + mc + " AS " + col)
		} else {
			alias := joinField(srt.Field)
			cte.add(", " + alias + ".value AS " + col)
		}
		sortCols = append(sortCols, col)
		dir := "ASC"
		if srt.Desc {
			dir = "DESC"
		}
		orderParts = append(orderParts, col+" "+dir+" NULLS LAST")
	}
	if text && !hasRelevance {
		orderParts = append(orderParts, "score DESC")
	}
	orderParts = append(orderParts, "doc_key", "position")
	orderSQL := strings.Join(orderParts, ", ")
	pOrderParts := make([]string, len(orderParts))
	for i, part := range orderParts {
		pOrderParts[i] = "p." + part
	}
	pOrderSQL := strings.Join(pOrderParts, ", ")

	cte.add(" FROM " + fromClause)
	cte.addExpr(joins)
	cte.add(" WHERE ")
	cte.addExpr(baseWhere)
	cte.add("), ranked AS (SELECT id, doc_key, position")
	if text {
		cte.add(", score")
	}
	for _, col := range sortCols {
		cte.add(", " + col)
	}
	cte.add(", ROW_NUMBER() OVER (PARTITION BY grp ORDER BY " + orderSQL + ") AS rn, COUNT(*) OVER (PARTITION BY grp) AS group_count FROM base)")
	return cte, sortCols, orderSQL, pOrderSQL
}

// highlights 返回文档 doc 中各文本字段命中查询词的片段。
func (ix *Index[D]) highlights(q queryTerms, doc D) map[string]Snippet {
	v := reflect.ValueOf(doc)
	out := map[string]Snippet{}
	for _, f := range ix.schema.text {
		if s, ok := highlight(ix.tok, q, strings.Join(f.texts(v), " ")); ok {
			out[f.name] = s
		}
	}
	return out
}

// facets 统计符合条件的文档在各分面字段上的取值和数量，每个字段最多 FacetLimit 个。
// 启用折叠时统计各分组排在最前的代表文档，与 Total 口径一致。
func (ix *Index[D]) facets(ctx context.Context, db bun.IDB, q Query, from string, where sqlExpr, inQueries []inQuery, text bool, tsq string) (map[string][]FacetValue, error) {
	limit := q.FacetLimit
	if limit <= 0 {
		limit = DefaultFacetLimit
	}
	var cte sqlExpr
	var flatMat matchedCTE
	if q.Collapse != "" {
		cte, _, _, _ = collapsedCTE(ix.schema, from, where, inQueries, q.Collapse, q.Sort, text, tsq)
	} else if len(inQueries) > 0 {
		flatMat = buildMatchedCTE(ix.schema, where, inQueries, false, "")
	}
	out := map[string][]FacetValue{}
	for _, name := range q.Facets {
		f := ix.schema.filters[name]
		if f == nil {
			return nil, errors.Newf("search: cannot facet by %q: not a filter field", name)
		}
		var rows []struct {
			Value string `bun:"value"`
			N     int    `bun:"n"`
		}
		var err error
		switch {
		case q.Collapse != "":
			args := append(append(append([]any(nil), cte.args...), name), limit)
			err = db.NewRaw(cte.sql()+" SELECT v.value, COUNT(*) AS n FROM search_values AS v WHERE v.field = ? AND v.entry_id IN "+
				"(SELECT id FROM ranked WHERE rn = 1) GROUP BY v.value ORDER BY n DESC, v.value LIMIT ?", args...).Scan(ctx, &rows)
		case len(inQueries) > 0:
			var fq sqlExpr
			fq.addExpr(flatMat.cte)
			fq.add(" SELECT v.value, COUNT(*) AS n FROM search_values AS v WHERE v.field = ? AND v.entry_id IN (SELECT m.id FROM matched AS m WHERE ", name)
			fq.addExpr(flatMat.pred)
			fq.add(") GROUP BY v.value ORDER BY n DESC, v.value LIMIT ?", limit)
			err = db.NewRaw(fq.sql(), fq.args...).Scan(ctx, &rows)
		default:
			args := append(append([]any{name}, where.args...), limit)
			err = db.NewRaw("SELECT v.value, COUNT(*) AS n FROM search_values AS v WHERE v.field = ? AND v.entry_id IN "+
				"(SELECT e.id FROM "+from+" WHERE "+where.sql()+") GROUP BY v.value ORDER BY n DESC, v.value LIMIT ?", args...).Scan(ctx, &rows)
		}
		if err != nil {
			return nil, errors.Wrapf(err, "search: facet %q", name)
		}
		values := make([]FacetValue, len(rows))
		for i, r := range rows {
			values[i] = FacetValue{Value: f.decode(r.Value), Count: r.N}
		}
		out[name] = values
	}
	return out, nil
}

// sqlExpr 是拼接中的 SQL 片段和它的参数。
type sqlExpr struct {
	b    strings.Builder
	args []any
}

// add 追加 SQL 片段和它的参数。
func (e *sqlExpr) add(sql string, args ...any) {
	e.b.WriteString(sql)
	e.args = append(e.args, args...)
}

// addExpr 追加另一个 SQL 片段和它的参数。
func (e *sqlExpr) addExpr(other sqlExpr) {
	e.b.WriteString(other.b.String())
	e.args = append(e.args, other.args...)
}

// sql 返回拼好的 SQL。
func (e *sqlExpr) sql() string { return e.b.String() }
