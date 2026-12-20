package mainqueue

import (
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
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
				for q.PostEvent(func() {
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
	synctest.Test(t, func(t *testing.T) {
		q := New(func(func()) {})
		q.Post(func() {})
		synctest.Wait()
		for range capacity {
			q.PostEvent(func() {})
		}
		result := make(chan bool, 1)
		go func() { result <- q.PostEvent(func() {}) }()
		synctest.Wait()
		if len(result) != 0 {
			t.Fatal("事件流没有在满队列上等待")
		}
		q.Close()
		if <-result {
			t.Fatal("关闭后仍然接收了等待中的事件")
		}
		<-q.Done()
	})
}

func TestPostFromFullBatchKeepsOrder(t *testing.T) {
	dispatch := make(chan func(), 1)
	q := New(func(run func()) { dispatch <- run })
	defer q.Close()
	var got []int
	q.Post(func() {
		q.Post(func() { got = append(got, capacity) })
	})
	first := <-dispatch
	for i := range capacity {
		q.PostEvent(func() { got = append(got, i) })
	}
	returned := make(chan struct{})
	go func() { first(); close(returned) }()
	select {
	case <-returned:
	case <-time.After(time.Second):
		t.Fatal("满队列中的界面回调卡在 Post")
	}
	for len(got) < capacity+1 {
		select {
		case run := <-dispatch:
			run()
		case <-time.After(time.Second):
			t.Fatal("界面回调丢失")
		}
	}
	for i, v := range got {
		if i != v {
			t.Fatalf("第 %d 项是 %d", i, v)
		}
	}
}
