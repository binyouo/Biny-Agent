//go:build !darwin

package webinput

func Park(uintptr, float64, float64) error { return ErrUnsupported }
func Unpark(uintptr)                       {}
func Forget(uintptr)                       {}

func Stretch(uintptr, float64, float64) (func(), error) { return nil, ErrUnsupported }

func Commands(_ uintptr, names []string) error {
	if len(names) > 0 {
		return ErrUnsupported
	}
	return nil
}
