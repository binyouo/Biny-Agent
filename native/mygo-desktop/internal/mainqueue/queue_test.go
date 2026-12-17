package mainqueue

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestKeepsOrderAndIgnoresNil(t *testing.T) {
	q := New(func(run func()) { run() })
	defer q.Close()
	var got []int
	done := make(chan struct{})
	if q.Post(nil) {
		t.Fatal("空任务不应进入队列")
	}
	for i := range 2000 {
		q.Post(func() { got = append(got, i) })
	}
	q.Post(func() { close(done) })
	<-done
	for i, v := range got {
		if i != v {
			t.Fatalf("第 %d 项是 %d", i, v)
		}
	}
	if len(got) != 2000 {
		t.Fatalf("执行了 %d 项", len(got))
	}
}

// 关闭与投递并发时不能触发 panic，也不能执行关闭之后的任务。
func TestCloseWhilePosting(t *testing.T) {
	for range 50 {
		q := New(func(run func()) { go run() })
		var closed atomic.Bool
		var late atomic.Int32
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() {
				for q.Post(func() {
					if closed.Load() {
						late.Add(1)
					}
				}) {
				}
			})
		}
		time.Sleep(time.Millisecond)
		q.Close()
		q.Close()
		wg.Wait()
		<-q.Done()
		closed.Store(true)
		time.Sleep(time.Millisecond)
		if late.Load() > 0 {
			t.Fatal("关闭后仍执行了任务")
		}
		if q.Post(func() {}) {
			t.Fatal("关闭后仍接收任务")
		}
	}
}

// 界面线程退出后 dispatch 不再执行任务，投递方必须能够脱身。
func TestCloseReleasesBlockedPosters(t *testing.T) {
	q := New(func(func()) {})
	released := make(chan struct{})
	go func() {
		for q.Post(func() {}) {
		}
		close(released)
	}()
	time.Sleep(20 * time.Millisecond)
	q.Close()
	select {
	case <-released:
	case <-time.After(time.Second):
		t.Fatal("投递方没有释放")
	}
	<-q.Done()
}
