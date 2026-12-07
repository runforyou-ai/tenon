package gemini_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/runforyou-ai/tenon/ai"
	"github.com/runforyou-ai/tenon/ai/gemini"
)

type recorded struct {
	path   string
	body   string
	header http.Header
}

func newTestServer(t *testing.T, fn func(w http.ResponseWriter, r *http.Request, body []byte)) (string, *[]recorded) {
	t.Helper()
	var got []recorded
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got = append(got, recorded{path: r.URL.Path, body: string(body), header: r.Header.Clone()})
		w.Header().Set("Content-Type", "application/json")
		fn(w, r, body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL, &got
}

var sampleQuestions = []ai.Question{
	ai.Choice("department", "由谁处理？", ai.ChoiceOption{Value: "technical", Description: "产品故障"}, ai.ChoiceOption{Value: "billing"}),
	ai.YesNo("escalate", "是否通知值班？").Criteria("核心功能不可用", "常规咨询"),
	ai.Score("severity", "有多严重？", ai.Level{Label: "轻微", Description: "不影响功能"}, ai.Level{Label: "严重"}),
}

const sampleResponse = `{
  "answers": {
    "department": {"type": "choice", "choice": "billing", "confidence": 0.82, "probabilities": {"billing": 0.82, "technical": 0.18}},
    "escalate": {"type": "noul", "noul": 0.97, "confidence": 0.97},
    "severity": {"type": "score", "score": 0.72, "legend": {"0": "轻微：不影响功能", "1": "严重"}, "probabilities": {"0": 0.28, "1": 0.72}, "confidence": 0.72}
  },
  "usage": {"total_input_tokens": 128, "total_output_tokens": 0, "total_tokens": 128}
}`

func TestDecideTextAndStructuredInput(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		baseURL string
	}{
		{name: "without v1beta", baseURL: ""},
		{name: "with v1beta suffix", baseURL: "/v1beta"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srvURL, got := newTestServer(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
				_, _ = io.WriteString(w, sampleResponse)
			})
			c := gemini.New(ai.ModelConfig{
				Model:   "gemini-decision-1",
				BaseURL: srvURL + tc.baseURL,
				APIKey:  "gk-test",
			})

			res, err := c.Decide(t.Context(), ai.DecisionRequest{
				Input:     map[string]any{"msg": "扣款两次"},
				Questions: sampleQuestions,
			})
			require.NoError(t, err)
			assert.Equal(t, "gemini-decision-1", res.Model)
			assert.Equal(t, 128, res.InputTokens)
			assert.Equal(t, 0, res.OutputTokens)
			assert.Equal(t, "billing", res.Answers["department"].Choice)
			assert.Equal(t, []float64{0.18, 0.82}, res.Answers["department"].Probabilities)
			assert.True(t, res.Answers["escalate"].Yes(0.9))
			assert.Equal(t, "严重", res.Answers["severity"].Label())

			require.Len(t, *got, 1)
			assert.Equal(t, "/v1beta/decisions", (*got)[0].path)
			assert.Equal(t, "gk-test", (*got)[0].header.Get("x-goog-api-key"))
			assert.JSONEq(t, `{
			  "model": "gemini-decision-1",
			  "input": "{\"msg\":\"扣款两次\"}",
			  "questions": {
			    "department": {"type": "choice", "instructions": "由谁处理？", "criteria": {"technical": "产品故障", "billing": ""}},
			    "escalate": {"type": "noul", "instructions": "是否通知值班？", "criteria": {"true_description": "核心功能不可用", "false_description": "常规咨询"}},
			    "severity": {"type": "score", "instructions": "有多严重？", "criteria": ["轻微：不影响功能", "严重"]}
			  }
			}`, (*got)[0].body)
		})
	}
}

func TestDecideAllModalitiesAndMediaOnly(t *testing.T) {
	t.Parallel()
	srvURL, got := newTestServer(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		_, _ = io.WriteString(w, `{"answers": {"ok": {"type": "noul", "noul": 0.94, "confidence": 0.94}}, "usage": {"total_input_tokens": 350, "total_output_tokens": 0}}`)
	})
	c := gemini.New(ai.ModelConfig{Model: "gemini-decision-1", BaseURL: srvURL, APIKey: "gk-test"})

	res, err := c.Decide(t.Context(), ai.DecisionRequest{
		Input: "客户发送如下附件",
		Media: []ai.Media{
			{Data: []byte("img"), MIME: "image/webp", Name: "shot"},
			{Data: []byte("aud"), MIME: "audio/ogg"},
			{Data: []byte("vid"), MIME: "video/mp4"},
			{Data: []byte("pdf"), MIME: "application/pdf", Name: "invoice.pdf"},
		},
		Questions: []ai.Question{ai.YesNo("ok", "附件是否完整？")},
	})
	require.NoError(t, err)
	assert.Equal(t, 350, res.InputTokens)

	var body map[string]any
	require.NoError(t, json.Unmarshal([]byte((*got)[0].body), &body))
	var want any
	require.NoError(t, json.Unmarshal([]byte(`[
	  {"type": "text", "text": "客户发送如下附件\n"},
	  {"type": "text", "text": "shot:\n"},
	  {"type": "image", "mime_type": "image/webp", "data": "aW1n"},
	  {"type": "audio", "mime_type": "audio/ogg", "data": "YXVk"},
	  {"type": "video", "mime_type": "video/mp4", "data": "dmlk"},
	  {"type": "text", "text": "invoice.pdf:\n"},
	  {"type": "document", "mime_type": "application/pdf", "data": "cGRm"}
	]`), &want))
	assert.Equal(t, want, body["input"])

	_, err = c.Decide(t.Context(), ai.DecisionRequest{
		Media:     []ai.Media{{Data: []byte("aud"), MIME: "audio/mpeg"}},
		Questions: []ai.Question{ai.YesNo("ok", "清晰？")},
	})
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal([]byte((*got)[1].body), &body))
	assert.Equal(t, []any{map[string]any{"type": "audio", "mime_type": "audio/mpeg", "data": "YXVk"}}, body["input"])
}

func TestDecidePromptFeedbackRetryAndErrors(t *testing.T) {
	t.Parallel()
	var hits atomic.Int32
	srvURL, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		n := hits.Add(1)
		if n == 1 {
			w.Header().Set("Retry-After-Ms", "1")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limit"}}`)
			return
		}
		if n == 2 {
			_, _ = io.WriteString(w, `{"answers":{},"prompt_feedback":{"block_reason":"safety","block_reason_message":"unsafe content"}}`)
			return
		}
		_, _ = io.WriteString(w, `{"answers":{"ok":{"type":"noul","noul":0.8}}}`)
	})
	c := gemini.New(ai.ModelConfig{Model: "gemini-decision-1", BaseURL: srvURL, APIKey: "gk-test", MaxRetries: 2})

	_, err := c.Decide(t.Context(), ai.DecisionRequest{
		Input:     "x",
		Questions: []ai.Question{ai.YesNo("ok", "?")},
	})
	assert.ErrorContains(t, err, "decision blocked (safety): unsafe content")
	assert.Equal(t, int32(2), hits.Load())

	for _, badMIME := range []string{"", "application/octet-stream", "application/zip"} {
		_, err = c.Decide(t.Context(), ai.DecisionRequest{
			Media:     []ai.Media{{Data: []byte("x"), MIME: badMIME}},
			Questions: []ai.Question{ai.YesNo("ok", "?")},
		})
		assert.ErrorContains(t, err, "media")
	}
}
