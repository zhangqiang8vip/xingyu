package rag

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestSelectFocusPassagesPrioritizesMatchedSectionAndBroadSummary(t *testing.T) {
	md := "# 架构概览\n星屿采用多租户隔离知识引擎。\n\n## 租约与防冲突机制\n每个终端智能体在修改文件前必须申请 TTL 为 15 分钟的文件写租约（Lease），避免并发覆盖。\n\n## 发布与脱敏\n发布到公开博客时自动剥离内网地址。"

	hits := selectFocusPassages("协同架构设计", md, "文件写租约的 TTL 是多久？", 2, false)
	if len(hits) == 0 {
		t.Fatalf("expected focus passage hit for lease TTL question")
	}
	if !strings.Contains(hits[0].text, "15 分钟") {
		t.Fatalf("expected top focus passage to contain 15 分钟, got %q", hits[0].text)
	}

	summaryHits := selectFocusPassages("协同架构设计", md, "帮我总结一下这篇文章的核心要点", 2, false)
	if len(summaryHits) == 0 {
		t.Fatalf("expected lead passages for broad summary question")
	}
}

func TestAnswerPublicSiteTierCascadeAndFocusOnly(t *testing.T) {
	svc := &ChatService{}
	docs := []PublicAskDoc{
		{
			DocumentID: uuid.New(),
			Slug:       "current-post",
			Title:      "潮汐与灯塔观测笔记",
			Summary:    "记录冬季海港灯塔信号变化",
			Markdown:   "## 信号灯规则\n当北风增强到七级以上时，港湾西侧灯塔会切换为双闪蓝色警示灯。",
		},
		{
			DocumentID: uuid.New(),
			Slug:       "sibling-post",
			Title:      "海港钟楼与退潮时刻",
			Summary:    "为什么渔船从不依赖码头旧钟",
			Markdown:   "## 潮汐校准\n码头的机械旧钟每周会慢四分钟，老船长只看礁石水线与双闪蓝色警示灯配合判断退潮。",
		},
	}

	// 1. 自动级联：当前阅读 current-post，询问同时涉及当前文与同博主另一篇公开文章的问题
	res, err := svc.AnswerPublicSite(
		context.Background(),
		"linyu",
		docs,
		"蓝色警示灯与退潮旧钟有什么关联？",
		"current-post",
		"",
		"",
		"北风七级切换蓝色警示灯",
		false,
	)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(res.Citations) < 3 {
		t.Fatalf("expected selection + current + sibling blog citations, got %d", len(res.Citations))
	}
	if res.Citations[0].Tier != "selection" {
		t.Fatalf("expected citation[0] tier=selection, got %s", res.Citations[0].Tier)
	}
	if res.Citations[1].Tier != "current" {
		t.Fatalf("expected citation[1] tier=current, got %s", res.Citations[1].Tier)
	}
	if res.Citations[2].Tier != "blog" || res.Citations[2].Slug != "sibling-post" {
		t.Fatalf("expected citation[2] tier=blog slug=sibling-post, got %+v", res.Citations[2])
	}

	// 2. 锁定仅限当前页 (focusOnly = true)：绝不混入同博主其他文章
	onlyRes, err := svc.AnswerPublicSite(
		context.Background(),
		"linyu",
		docs,
		"码头旧钟每周慢几分钟？",
		"current-post",
		"",
		"",
		"",
		true,
	)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, c := range onlyRes.Citations {
		if c.Slug == "sibling-post" || c.Tier == "blog" {
			t.Fatalf("focusOnly=true leaked sibling blog post citation: %+v", c)
		}
	}
}
