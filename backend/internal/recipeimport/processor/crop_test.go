package processor

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"strings"
	"testing"
)

func testJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for x := 0; x < w; x++ {
		for y := 0; y < h; y++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 128, 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestCropJPEG(t *testing.T) {
	out, err := CropJPEG(testJPEG(t, 100, 100), [4]float64{0.5, 0, 1, 0.5})
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 50 || b.Dy() != 50 {
		t.Fatalf("size %v", b)
	}
}

func TestCropJPEGClampsAndRejectsInvalid(t *testing.T) {
	src := testJPEG(t, 100, 80)
	out, err := CropJPEG(src, [4]float64{-1, -1, 2, 2})
	if err != nil {
		t.Fatal(err)
	}
	img, _ := jpeg.Decode(bytes.NewReader(out))
	if b := img.Bounds(); b.Dx() != 100 || b.Dy() != 80 {
		t.Fatalf("clamped size %v", b)
	}
	for _, box := range [][4]float64{{0.5, 0, 0.5, 1}, {0, 0.7, 1, 0.3}, {1.5, 0, 2, 1}} {
		if _, err := CropJPEG(src, box); err == nil {
			t.Errorf("box %v accepted", box)
		}
	}
	if _, err := CropJPEG([]byte("nope"), [4]float64{0, 0, 1, 1}); err == nil {
		t.Error("garbage accepted")
	}
}

func TestCropJPEGRejectsHugeDimensions(t *testing.T) {
	src := testJPEG(t, 10, 10)
	i := bytes.Index(src, []byte{0xFF, 0xC0})
	if i < 0 {
		t.Fatal("no SOF0")
	}
	binary.BigEndian.PutUint16(src[i+5:], 10000)
	binary.BigEndian.PutUint16(src[i+7:], 10000)
	if _, err := CropJPEG(src, [4]float64{0, 0, 1, 1}); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("err = %v", err)
	}
}
