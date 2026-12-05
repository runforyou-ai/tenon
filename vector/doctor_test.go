package vector_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/runforyou-ai/tenon/ai/aitest"
	"github.com/runforyou-ai/tenon/database/dbtest"
	"github.com/runforyou-ai/tenon/doctor"
	"github.com/runforyou-ai/tenon/vector"
	"github.com/runforyou-ai/tenon/vector/vectortest"
)

// indexResult 返回 store 上 chunks 索引的检查结果，并确认 Qdrant 连得上。
func indexResult(t *testing.T, store *vector.Store) doctor.DoctorResult {
	t.Helper()
	results := doctor.Run(context.Background(), vector.Doctor(store, chunks.Name())).Results
	if results[0].Check != "qdrant" || results[0].Status != doctor.Passed {
		t.Fatalf("qdrant = %+v", results[0])
	}
	return results[1]
}

func TestDoctor(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := setup(t)
	shared := newShared(t, f.db)
	oldModel := vector.Model{Name: "old", Dims: dims, Embedder: aitest.NewEmbedder(dims)}
	old := shared.store(oldModel)
	if res := indexResult(t, old); res.Status != doctor.Passed {
		t.Errorf("before the index is built: %+v", res)
	}
	f.src.set("a", chunkDoc{Text: "付款条件"})
	if err := chunks.Refresh(ctx, old, f.src.load, "a"); err != nil {
		t.Fatal(err)
	}
	if res := indexResult(t, old); res.Status != doctor.Passed {
		t.Errorf("built with the configured model: %+v", res)
	}

	newModel := vector.Model{Name: "new", Dims: dims / 2, Embedder: aitest.NewEmbedder(dims / 2)}
	res := indexResult(t, shared.store(newModel, vector.WithPrevious(oldModel)))
	if res.Status != doctor.Warning || !strings.Contains(res.Summary, `previous model "old"`) ||
		!strings.Contains(res.Fix, "search reindex "+chunks.Name()) {
		t.Errorf("still on the previous model: %+v", res)
	}
	res = indexResult(t, shared.store(newModel))
	if res.Status != doctor.Failed || !strings.Contains(res.Summary, "not configured") || !strings.Contains(res.Fix, "WithPrevious") {
		t.Errorf("model changed without WithPrevious: %+v", res)
	}
}

func TestDoctorBeforeMigrations(t *testing.T) {
	t.Parallel()
	store := vectortest.New(t, dbtest.Open(t, nil), vector.Model{Name: "m", Dims: dims, Embedder: aitest.NewEmbedder(dims)})
	if res := indexResult(t, store); res.Status != doctor.Skipped {
		t.Errorf("before migrations: %+v", res)
	}
}

func TestDoctorDynamic(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	f := setup(t)
	shared := newShared(t, f.db)

	var configured bool
	curModel := vector.Model{Name: "dyn-v1", Dims: dims, Embedder: aitest.NewEmbedder(dims)}
	dynStore := vector.NewDynamic(shared.db, shared.client, func(context.Context) (vector.Model, error) {
		if !configured {
			return vector.Model{}, errors.New("not configured")
		}
		return curModel, nil
	}, vector.WithPrefix(shared.prefix))

	if res := indexResult(t, dynStore); res.Status != doctor.Skipped {
		t.Fatalf("unconfigured dynamic store before index built: %+v", res)
	}

	configured = true
	f.src.set("a", chunkDoc{Text: "付款条件"})
	if err := chunks.Refresh(ctx, dynStore, f.src.load, "a"); err != nil {
		t.Fatal(err)
	}
	if res := indexResult(t, dynStore); res.Status != doctor.Passed {
		t.Fatalf("built with dynamic model: %+v", res)
	}
	hits, err := chunks.Search(ctx, dynStore, vector.Query{Input: vector.Text("付款")})
	if err != nil || len(hits) != 1 {
		t.Fatalf("dynamic search = %+v, err=%v", hits, err)
	}

	// 运行时切换模型：未声明 WithPrevious 时自检失败，声明 WithPrevious 后降为提示重建的警告。
	prevModel := curModel
	curModel = vector.Model{Name: "dyn-v2", Dims: dims / 2, Embedder: aitest.NewEmbedder(dims / 2)}
	freshDyn := vector.NewDynamic(shared.db, shared.client, func(context.Context) (vector.Model, error) {
		return curModel, nil
	}, vector.WithPrefix(shared.prefix))
	if res := indexResult(t, freshDyn); res.Status != doctor.Failed {
		t.Fatalf("dynamic model changed without WithPrevious: %+v", res)
	}

	withPrev := vector.NewDynamic(shared.db, shared.client, func(context.Context) (vector.Model, error) {
		return curModel, nil
	}, vector.WithPrefix(shared.prefix), vector.WithPrevious(prevModel))
	if res := indexResult(t, withPrev); res.Status != doctor.Warning {
		t.Fatalf("dynamic model changed with WithPrevious: %+v", res)
	}
}
