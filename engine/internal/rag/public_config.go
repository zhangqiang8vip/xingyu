package rag

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/xingyu/engine/internal/security"
	"io"
	"os"
	"regexp"
	"time"
)

type PublicQA struct {
	Model     string `json:"model"`
	Reasoning string `json:"reasoningEffort"`
	MaxTokens int    `json:"maxTokens"`
	Timeout   int    `json:"timeoutMs"`
}

var freeModel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,60}/[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}:free$`)

func ParsePublicQA(data []byte) (PublicQA, error) {
	var config PublicQA
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&config) != nil || d.Decode(new(any)) != io.EOF ||
		len(config.Model) > 130 || (config.Model != "openrouter/free" && !freeModel.MatchString(config.Model)) ||
		config.MaxTokens < 512 || config.MaxTokens > 8192 || config.Timeout < 10000 || config.Timeout > 60000 ||
		(config.Reasoning != "low" && config.Reasoning != "medium" && config.Reasoning != "high" && config.Reasoning != "default") {
		return PublicQA{}, errors.New("invalid free model settings")
	}
	return config, nil
}
func (config PublicQA) Chat() *ChatService {
	return &ChatService{llmModel: config.Model, llmBaseURL: "https://openrouter.ai/api/v1",
		llmAPIKey: os.Getenv("OPENROUTER_API_KEY"), httpClient: security.NewSSRFSafeClient(time.Duration(config.Timeout) * time.Millisecond),
		maxTokens: config.MaxTokens, reasoning: config.Reasoning}
}
func (config PublicQA) Check(ctx context.Context) bool {
	c := config.Chat()
	if c.llmAPIKey == "" {
		return false
	}
	reply, err := c.callLLMWithSystem(ctx, "Reply OK.", "Check availability.", "")
	return err == nil && reply != ""
}
