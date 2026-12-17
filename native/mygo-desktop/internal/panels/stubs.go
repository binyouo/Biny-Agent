package panels

type commit struct{}
type renderings struct{ items []int }

func newCommit(*Panels, string) *commit { return &commit{} }
func (*commit) view()                   {}
func (p *Panels) renderingView(*scope)  {}
