package webhost

import (
	"encoding/json"
	"net"
	"regexp"
	"testing"
)

func TestGuardBlocksPrivateAddressesOnly(t *testing.T) {
	source, err := guardSource([]net.Addr{&net.IPNet{IP: net.IPv4(203, 0, 113, 9), Mask: net.CIDRMask(24, 32)}})
	if err != nil {
		t.Fatal(err)
	}
	var rules []struct {
		Trigger struct {
			Filter string `json:"url-filter"`
		} `json:"trigger"`
	}
	if err := json.Unmarshal([]byte(source), &rules); err != nil {
		t.Fatal(err)
	}
	blocked := func(url string) bool {
		for _, rule := range rules {
			if regexp.MustCompile("(?i)" + rule.Trigger.Filter).MatchString(url) {
				return true
			}
		}
		return false
	}
	for _, host := range []string{
		"localhost", "a.localhost", "localhost.", "127.0.0.1", "0.0.0.0", "10.64.6.65", "100.64.0.1", "100.99.1.1", "100.115.1.1", "100.127.255.255",
		"169.254.169.254", "172.16.0.1", "172.20.1.1", "172.31.255.1", "192.168.1.1", "[::1]", "[fe80::1]", "[::ffff:a00:1]", "203.0.113.9", "user@127.0.0.1",
	} {
		if !blocked("http://"+host+"/") || !blocked("ws://"+host+":81/x") {
			t.Errorf("没有挡住 %s", host)
		}
	}
	for _, host := range []string{
		"example.com", "10.example.com", "localhost.example.com", "notlocalhost", "1.1.1.1", "100.63.0.1", "100.128.0.1", "172.15.0.1", "172.32.0.1",
		"192.167.1.1", "169.253.1.1", "203.0.113.90", "110.1.1.1", "127.0.0.1.example.com",
	} {
		if blocked("http://" + host + "/?next=http://127.0.0.1/") {
			t.Errorf("误挡了 %s", host)
		}
	}
}
