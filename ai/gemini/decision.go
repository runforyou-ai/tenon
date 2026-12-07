package gemini

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"strconv"
	"strings"

	"github.com/cockroachdb/errors"

	"github.com/runforyou-ai/tenon/ai"
)

type answer struct {
	Type          string             `json:"type"`
	Noul          float64            `json:"noul"`
	Choice        string             `json:"choice"`
	Score         float64            `json:"score"`
	Confidence    float64            `json:"confidence"`
	Probabilities map[string]float64 `json:"probabilities"`
}

type promptFeedback struct {
	BlockReason        string `json:"block_reason"`
	BlockReasonMessage string `json:"block_reason_message"`
}

type response struct {
	Answers        map[string]answer `json:"answers"`
	PromptFeedback *promptFeedback   `json:"prompt_feedback"`
	Usage          struct {
		TotalInputTokens  int `json:"total_input_tokens"`
		TotalOutputTokens int `json:"total_output_tokens"`
		TotalTokens       int `json:"total_tokens"`
	} `json:"usage"`
}

var supportedDocumentMIMEs = map[string]bool{
	"application/pdf": true,
	"text/csv":        true,
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": true,
	"application/vnd.ms-powerpoint":                                             true,
	"application/vnd.oasis.opendocument.presentation":                           true,
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document":   true,
	"application/msword": true,
	"application/vnd.openxmlformats-officedocument.wordprocessingml.template": true,
	"application/vnd.oasis.opendocument.text":                                 true,
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":       true,
	"application/vnd.ms-excel":                                                true,
	"application/vnd.oasis.opendocument.spreadsheet":                          true,
}

// Decide 实现 ai.Decider，调用 Google Gemini Decisions 接口（POST /v1beta/decisions）。
func (c *Client) Decide(ctx context.Context, req ai.DecisionRequest) (ai.Decision, error) {
	if err := req.Validate(); err != nil {
		return ai.Decision{}, err
	}
	inputVal, err := encodeInput(req)
	if err != nil {
		return ai.Decision{}, err
	}
	body := object{
		{"model", c.model},
		{"input", inputVal},
		{"questions", encodeQuestions(req.Questions)},
	}
	var resp response
	if err := c.post(ctx, "/v1beta/decisions", body, &resp); err != nil {
		return ai.Decision{}, errors.Wrap(err, "ai/gemini: decide")
	}
	if resp.PromptFeedback != nil && resp.PromptFeedback.BlockReason != "" {
		if resp.PromptFeedback.BlockReasonMessage != "" {
			return ai.Decision{}, errors.Newf("ai/gemini: decision blocked (%s): %s", resp.PromptFeedback.BlockReason, resp.PromptFeedback.BlockReasonMessage)
		}
		return ai.Decision{}, errors.Newf("ai/gemini: decision blocked (%s)", resp.PromptFeedback.BlockReason)
	}
	out := ai.Decision{
		Answers:      make(map[string]ai.Answer, len(req.Questions)),
		Model:        c.model,
		InputTokens:  resp.Usage.TotalInputTokens,
		OutputTokens: resp.Usage.TotalOutputTokens,
	}
	for _, q := range req.Questions {
		a, ok := resp.Answers[q.Name]
		if !ok {
			return ai.Decision{}, errors.Newf("ai/gemini: no answer for question %q", q.Name)
		}
		got, err := answerOf(q, a)
		if err != nil {
			return ai.Decision{}, err
		}
		out.Answers[q.Name] = got
	}
	return out, nil
}

// encodeInput 按 Gemini Decisions 规范编码输入材料：纯文本/JSON 无媒体时直传字符串，带媒体时使用标准内容块数组。
func encodeInput(req ai.DecisionRequest) (any, error) {
	media := req.AllMedia()
	if len(media) == 0 {
		if s, ok := req.Input.(string); ok {
			return s, nil
		}
		raw, err := json.Marshal(req.Input)
		if err != nil {
			return nil, errors.Wrap(err, "ai/gemini: marshal input")
		}
		return string(raw), nil
	}

	var blocks []any
	if req.Input != nil && req.Input != "" {
		var text string
		if s, ok := req.Input.(string); ok {
			text = s
		} else {
			raw, err := json.Marshal(req.Input)
			if err != nil {
				return nil, errors.Wrap(err, "ai/gemini: marshal input")
			}
			text = string(raw)
		}
		blocks = append(blocks, map[string]string{"type": "text", "text": text + "\n"})
	}
	for _, m := range media {
		if m.Name != "" {
			blocks = append(blocks, map[string]string{"type": "text", "text": m.Name + ":\n"})
		}
		mimeType, blockType, err := mediaBlockType(m.MIME)
		if err != nil {
			return nil, err
		}
		blocks = append(blocks, map[string]string{
			"type":      blockType,
			"mime_type": mimeType,
			"data":      base64.StdEncoding.EncodeToString(m.Data),
		})
	}
	return blocks, nil
}

func mediaBlockType(rawMIME string) (mimeType, blockType string, err error) {
	trimmed := strings.TrimSpace(rawMIME)
	if trimmed == "" {
		return "", "", errors.New("ai/gemini: media MIME is required")
	}
	parsed, _, parseErr := mime.ParseMediaType(trimmed)
	if parseErr != nil {
		return "", "", errors.Newf("ai/gemini: unsupported media MIME %q", rawMIME)
	}
	parsed = strings.ToLower(parsed)
	switch {
	case strings.HasPrefix(parsed, "image/"):
		return parsed, "image", nil
	case strings.HasPrefix(parsed, "audio/"):
		return parsed, "audio", nil
	case strings.HasPrefix(parsed, "video/"):
		return parsed, "video", nil
	case supportedDocumentMIMEs[parsed]:
		return parsed, "document", nil
	default:
		return "", "", errors.Newf("ai/gemini: unsupported media MIME %q", rawMIME)
	}
}

func encodeQuestions(qs []ai.Question) object {
	out := make(object, len(qs))
	for i, q := range qs {
		fields := object{{"type", ""}, {"instructions", q.Instructions}}
		switch q.Kind {
		case ai.YesNoQuestion:
			fields[0].v = "noul"
			if q.IfTrue != "" || q.IfFalse != "" {
				var crit object
				if q.IfTrue != "" {
					crit = append(crit, field{"true_description", q.IfTrue})
				}
				if q.IfFalse != "" {
					crit = append(crit, field{"false_description", q.IfFalse})
				}
				fields = append(fields, field{"criteria", crit})
			}
		case ai.ChoiceQuestion:
			fields[0].v = "choice"
			crit := make(object, len(q.Options))
			for j, o := range q.Options {
				crit[j] = field{o.Value, o.Description}
			}
			fields = append(fields, field{"criteria", crit})
		case ai.ScoreQuestion:
			fields[0].v = "score"
			crit := make([]string, len(q.Levels))
			for j, l := range q.Levels {
				crit[j] = l.Label
				if l.Description != "" {
					crit[j] += "：" + l.Description
				}
			}
			fields = append(fields, field{"criteria", crit})
		}
		out[i] = field{q.Name, fields}
	}
	return out
}

func answerOf(q ai.Question, a answer) (ai.Answer, error) {
	if a.Type == "refusal" {
		return ai.NewAnswer(q, ai.Answer{Refused: true}), nil
	}
	want := map[ai.QuestionKind]string{
		ai.YesNoQuestion:  "noul",
		ai.ChoiceQuestion: "choice",
		ai.ScoreQuestion:  "score",
	}[q.Kind]
	if a.Type != want {
		return ai.Answer{}, errors.Newf("ai/gemini: question %q answered as %q, want %q", q.Name, a.Type, want)
	}
	out := ai.Answer{
		Probability:   a.Noul,
		Choice:        a.Choice,
		Score:         a.Score,
		Confidence:    a.Confidence,
		HasConfidence: true,
	}
	switch q.Kind {
	case ai.ChoiceQuestion:
		out.Probabilities = make([]float64, len(q.Options))
		for i, o := range q.Options {
			out.Probabilities[i] = a.Probabilities[o.Value]
		}
	case ai.ScoreQuestion:
		out.Probabilities = make([]float64, len(q.Levels))
		for k, p := range a.Probabilities {
			i, err := strconv.Atoi(k)
			if err != nil || i < 0 || i >= len(q.Levels) {
				return ai.Answer{}, errors.Newf("ai/gemini: question %q has unknown level %q", q.Name, k)
			}
			out.Probabilities[i] = p
		}
	}
	return ai.NewAnswer(q, out), nil
}

type object []field

type field struct {
	k string
	v any
}

func (o object) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, f := range o {
		if i > 0 {
			b.WriteByte(',')
		}
		k, err := json.Marshal(f.k)
		if err != nil {
			return nil, err
		}
		v, err := json.Marshal(f.v)
		if err != nil {
			return nil, err
		}
		b.Write(k)
		b.WriteByte(':')
		b.Write(v)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}
