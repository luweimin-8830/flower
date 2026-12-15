package bridge

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"gorm.io/gorm"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMode(t *testing.T) {
	for _, mode := range []string{"", "mysql", "cloudbase", "typo"} {
		t.Setenv("DB_MODE", mode)
		t.Setenv("FLOWER_DB_SECRET", "")
		err := Init()
		if Enabled() || (err == nil) != (mode == "" || mode == "mysql") {
			t.Fatalf("mode %q did not fail closed", mode)
		}
	}
}
func TestSignedCalls(t *testing.T) {
	key := "0123456789abcdef0123456789abcdef"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var envelope struct{ Payload, Signature string }
		if json.NewDecoder(r.Body).Decode(&envelope) != nil {
			t.Error("bad envelope")
			return
		}
		h := hmac.New(sha256.New, []byte(key))
		h.Write([]byte(envelope.Payload))
		if hex.EncodeToString(h.Sum(nil)) != envelope.Signature {
			t.Error("signature")
		}
		var req struct{ Actor, Op, Nonce string }
		if json.Unmarshal([]byte(envelope.Payload), &req) != nil || len(req.Nonce) != 32 {
			t.Error("bad payload")
		}
		if req.Op == "Health" {
			w.Write([]byte(`{"code":"OK","data":"cloud1-5gi2oim70d96d538"}`))
			return
		}
		if req.Actor != "test" {
			t.Error("missing identity")
		}
		w.Write([]byte(`{"code":"NOT_FOUND"}`))
	}))
	defer server.Close()
	t.Setenv("DB_MODE", "cloudbase")
	t.Setenv("FLOWER_DB_URL", server.URL)
	t.Setenv("FLOWER_DB_SECRET", key)
	defer func() { active = nil }()
	if err := Init(); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(Call(As(context.Background(), "test"), "GetUserByOpenID", nil, "test"), gorm.ErrRecordNotFound) {
		t.Error("login missing record mapping")
	}
}
