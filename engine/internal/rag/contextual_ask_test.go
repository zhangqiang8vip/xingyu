package rag

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestSelectFocusPassagesPrioritizesMatchedSectionAndBroadSummary(t *testing.T) {
	md := "# \u67b6\u6784\u6982\u89c8\n\u661f\u5c7f\u91c7\u7528\u591a\u79df\u6237\u9694\u79bb\u77e5\u8bc6\u5f15\u64ce。\n\n## \u79df\u7ea6\u4e0e\u9632\u51b2\u7a81\u673a\u5236\n\u6bcf\u4e2a\u7ec8\u7aef\u667a\u80fd\u4f53\u5728\u4fee\u6539\u6587\u4ef6\u524d\u5fc5\u987b\u7533\u8bf7 TTL \u4e3a 15 \u5206\u949f\u7684\u6587\u4ef6\u5199\u79df\u7ea6（Lease），\u907f\u514d\u5e76\u53d1\u8986\u76d6。\n\n## \u53d1\u5e03\u4e0e\u8131\u654f\n\u53d1\u5e03\u5230\u516c\u5f00\u535a\u5ba2\u65f6\u81ea\u52a8\u5265\u79bb\u5185\u7f51\u5730\u5740。"

	hits := selectFocusPassages("\u534f\u540c\u67b6\u6784\u8bbe\u8ba1", md, "\u6587\u4ef6\u5199\u79df\u7ea6\u7684 TTL \u662f\u591a\u4e45？", 2, false)
	if len(hits) == 0 {
		t.Fatalf("expected focus passage hit for lease TTL question")
	}
	if !strings.Contains(hits[0].text, "15 \u5206\u949f") {
		t.Fatalf("expected the lease duration in the first passage, got %q", hits[0].text)
	}

	summaryHits := selectFocusPassages("\u534f\u540c\u67b6\u6784\u8bbe\u8ba1", md, "\u5e2e\u6211\u603b\u7ed3\u4e00\u4e0b\u8fd9\u7bc7\u6587\u7ae0\u7684\u6838\u5fc3\u8981\u70b9", 2, false)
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
			Title:      "\u6f6e\u6c50\u4e0e\u706f\u5854\u89c2\u6d4b\u7b14\u8bb0",
			Summary:    "\u8bb0\u5f55\u51ac\u5b63\u6d77\u6e2f\u706f\u5854\u4fe1\u53f7\u53d8\u5316",
			Markdown:   "## \u4fe1\u53f7\u706f\u89c4\u5219\n\u5f53\u5317\u98ce\u589e\u5f3a\u5230\u4e03\u7ea7\u4ee5\u4e0a\u65f6，\u6e2f\u6e7e\u897f\u4fa7\u706f\u5854\u4f1a\u5207\u6362\u4e3a\u53cc\u95ea\u84dd\u8272\u8b66\u793a\u706f。",
		},
		{
			DocumentID: uuid.New(),
			Slug:       "sibling-post",
			Title:      "\u6d77\u6e2f\u949f\u697c\u4e0e\u9000\u6f6e\u65f6\u523b",
			Summary:    "\u4e3a\u4ec0\u4e48\u6e14\u8239\u4ece\u4e0d\u4f9d\u8d56\u7801\u5934\u65e7\u949f",
			Markdown:   "## \u6f6e\u6c50\u6821\u51c6\n\u7801\u5934\u7684\u673a\u68b0\u65e7\u949f\u6bcf\u5468\u4f1a\u6162\u56db\u5206\u949f，\u8001\u8239\u957f\u53ea\u770b\u7901\u77f3\u6c34\u7ebf\u4e0e\u53cc\u95ea\u84dd\u8272\u8b66\u793a\u706f\u914d\u5408\u5224\u65ad\u9000\u6f6e。",
		},
	}

	// Include related evidence from the same public site.
	res, err := svc.AnswerPublicSite(
		context.Background(),
		"linyu",
		docs,
		"\u84dd\u8272\u8b66\u793a\u706f\u4e0e\u9000\u6f6e\u65e7\u949f\u6709\u4ec0\u4e48\u5173\u8054？",
		"current-post",
		"",
		"",
		"\u5317\u98ce\u4e03\u7ea7\u5207\u6362\u84dd\u8272\u8b66\u793a\u706f",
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

	// With focusOnly, exclude other articles.
	onlyRes, err := svc.AnswerPublicSite(
		context.Background(),
		"linyu",
		docs,
		"\u7801\u5934\u65e7\u949f\u6bcf\u5468\u6162\u51e0\u5206\u949f？",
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
