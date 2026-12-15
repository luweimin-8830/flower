// Package bridge sends only named Flower operations to the private database service.
package bridge

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"gorm.io/gorm"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"
)

type identity struct{}

func As(ctx context.Context, openID string) context.Context {
	return context.WithValue(ctx, identity{}, openID)
}

type client struct {
	endpoint, secret string
	http             *http.Client
}

var active *client

func Enabled() bool { return active != nil }
func Init() error {
	switch os.Getenv("DB_MODE") {
	case "", "mysql":
		return nil
	case "cloudbase":
	default:
		return errors.New("unknown DB_MODE")
	}
	endpoint, key := os.Getenv("FLOWER_DB_URL"), os.Getenv("FLOWER_DB_SECRET")
	u, e := url.Parse(endpoint)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "127.0.0.1")) || len(key) < 32 {
		return errors.New("invalid FLOWER_DB_URL or FLOWER_DB_SECRET")
	}
	c := &client{endpoint, key, &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	var env string
	if err := c.call(context.Background(), "Health", &env); err != nil {
		return err
	}
	if env != "cloud1-5gi2oim70d96d538" {
		return errors.New("wrong Flower environment")
	}
	active = c
	return nil
}

func Call(ctx context.Context, op string, out any, args ...any) error {
	if active == nil {
		return errors.New("Flower bridge disabled")
	}
	return active.call(ctx, op, out, args...)
}
func (c *client) call(ctx context.Context, op string, out any, args ...any) error {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	actor, _ := ctx.Value(identity{}).(string)
	payload, err := json.Marshal(map[string]any{"op": op, "actor": actor, "args": args, "ts": time.Now().Unix(), "nonce": hex.EncodeToString(nonce)})
	if err != nil {
		return err
	}
	mac := hmac.New(sha256.New, []byte(c.secret))
	mac.Write(payload)
	body, _ := json.Marshal(map[string]string{"payload": string(payload), "signature": hex.EncodeToString(mac.Sum(nil))})
	req, err := http.NewRequestWithContext(ctx, "POST", c.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return errors.New("Flower 数据服务连接失败")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("Flower 数据服务 HTTP %d", res.StatusCode)
	}
	var answer struct {
		Code string
		Data json.RawMessage
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&answer); err != nil {
		return errors.New("数据响应格式错误")
	}
	switch answer.Code {
	case "NOT_FOUND":
		return gorm.ErrRecordNotFound
	case "DENIED":
		return errors.New("无权访问该家庭数据")
	case "DUPLICATE":
		return errors.New("记录已经存在")
	case "READ_ONLY":
		return errors.New("数据库处于只读模式")
	case "OK":
	default:
		return fmt.Errorf("%s 数据操作失败", op)
	}
	if out == nil {
		return nil
	}
	if len(answer.Data) == 0 || string(answer.Data) == "null" {
		return errors.New("缺少返回数据")
	}
	return json.Unmarshal(answer.Data, out)
}
