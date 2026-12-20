// Package mainqueue 把其他 goroutine 的工作按批送到界面线程。
package mainqueue

import "sync"

const (
	capacity  = 512
	batchSize = 128
)

// Queue 按投递顺序执行任务。只有适配器的读取方可以等待空位。
type Queue struct {
	changed     *sync.Cond
	items       []func()
	closed      bool
	quit, ended chan struct{}
}

// New 启动队列。dispatch 负责让 run 在界面线程执行，可以立即返回；应用退出后允许不执行。
func New(dispatch func(run func())) *Queue {
	q := &Queue{changed: sync.NewCond(&sync.Mutex{}), quit: make(chan struct{}), ended: make(chan struct{})}
	go q.pump(dispatch)
	return q
}

// Post 可能来自正在执行的界面回调，必须允许它排到队尾并立即返回。
func (q *Queue) Post(fn func()) bool { return q.post(fn, false) }

// PostEvent 仅供后台事件流使用。积压时暂停读取，让适配器合并增量。
func (q *Queue) PostEvent(fn func()) bool { return q.post(fn, true) }

func (q *Queue) post(fn func(), wait bool) bool {
	if fn == nil {
		return false
	}
	q.changed.L.Lock()
	defer q.changed.L.Unlock()
	for wait && !q.closed && len(q.items) >= capacity {
		q.changed.Wait()
	}
	if q.closed {
		return false
	}
	q.items = append(q.items, fn)
	if len(q.items) == 1 {
		q.changed.Signal()
	}
	return true
}

// Close 停止接收并丢弃未执行的任务，可以重复调用。
func (q *Queue) Close() {
	q.changed.L.Lock()
	defer q.changed.L.Unlock()
	if !q.closed {
		q.closed = true
		q.items = nil
		close(q.quit)
		q.changed.Broadcast()
	}
}

// Done 在后台 goroutine 结束后关闭。
func (q *Queue) Done() <-chan struct{} { return q.ended }

func (q *Queue) take() []func() {
	q.changed.L.Lock()
	defer q.changed.L.Unlock()
	for !q.closed && len(q.items) == 0 {
		q.changed.Wait()
	}
	n := min(batchSize, len(q.items))
	batch := q.items[:n:n]
	q.items = q.items[n:]
	q.changed.Broadcast()
	return batch
}

func (q *Queue) pump(dispatch func(func())) {
	defer close(q.ended)
	for {
		batch := q.take()
		if len(batch) == 0 {
			return
		}
		started, finished := make(chan struct{}), make(chan struct{})
		dispatch(func() {
			close(started)
			defer clear(batch)
			defer close(finished)
			for _, fn := range batch {
				select {
				case <-q.quit:
					return
				default:
					fn()
				}
			}
		})
		select {
		case <-finished:
		case <-q.quit:
			// 窗口退出时可能永远不再执行 dispatch，只等已经进入的回调。
			select {
			case <-started:
				<-finished
			default:
			}
			return
		}
	}
}
