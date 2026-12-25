package kit

// PointerAt 是指针在窗口里的位置，离开窗口时 Inside 为假。头像的视线跟随它。
type PointerAt struct {
	X, Y   float32
	Inside bool
}
