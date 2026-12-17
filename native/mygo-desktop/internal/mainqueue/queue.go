// Package mainqueue 把其他 goroutine 的工作按批送到界面线程。
package mainqueue

import "sync"

// capacity 限制积压量。写满后投递方等待，适配器随之停止读取并在自己一侧合并增量。
const (
	capacity  = 512
	batchSize = 128
)

// Queue 按投递顺序执行任务。关闭后投递直接返回，不会向已关闭的通道发送。
type Queue struct {
	items chan func()
	quit  chan struct{}
	once  sync.Once
	ended chan struct{}
}

// New 启动队列。dispatch 负责让 run 在界面线程执行，可以立即返回；应用退出后允许不执行。
func New(dispatch func(run func())) *Queue {
	q := &Queue{items: make(chan func(), capacity), quit: make(chan struct{}), ended: make(chan struct{})}
	go q.pump(dispatch)
	return q
}

// Post 投递一个任务，返回是否接收。不能在界面线程调用，否则写满时会互相等待。
func (q *Queue) Post(fn func()) bool {
	if fn == nil {
		return false
	}
	select {
	case <-q.quit:
		return false
	default:
	}
	select {
	case q.items <- fn:
		return true
	case <-q.quit:
		return false
	}
}

// Close 停止接收并丢弃未执行的任务，可以重复调用。
func (q *Queue) Close() { q.once.Do(func() { close(q.quit) }) }

// Done 在后台 goroutine 结束后关闭。
func (q *Queue) Done() <-chan struct{} { return q.ended }

func (q *Queue) pump(dispatch func(func())) {
	defer close(q.ended)
	for {
		var batch []func()
		select {
		case <-q.quit:
			return
		case fn := <-q.items:
			batch = append(batch, fn)
		}
	collect:
		for len(batch) < batchSize {
			select {
			case fn := <-q.items:
				batch = append(batch, fn)
			default:
				break collect
			}
		}
		finished := make(chan struct{})
		dispatch(func() {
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
		// 等这一批执行完再取下一批，界面忙时积压留在通道里。
		select {
		case <-finished:
		case <-q.quit:
			return
		}
	}
}
