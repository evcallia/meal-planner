package processor

import (
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"math"
)

const (
	cropQuality = 85
	maxPixels   = 40_000_000
)

// CropJPEG crops a JPEG to box = [x0, y0, x1, y1] as fractions of the image,
// clamped to [0,1]. A box that is empty after clamping is an error.
func CropJPEG(jpg []byte, box [4]float64) ([]byte, error) {
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(jpg))
	if err != nil {
		return nil, err
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return nil, errors.New("image too large to crop")
	}
	img, err := jpeg.Decode(bytes.NewReader(jpg))
	if err != nil {
		return nil, err
	}
	clamp := func(v float64) float64 { return math.Max(0, math.Min(1, v)) }
	x0, y0, x1, y1 := clamp(box[0]), clamp(box[1]), clamp(box[2]), clamp(box[3])
	if math.IsNaN(box[0]+box[1]+box[2]+box[3]) || x0 >= x1 || y0 >= y1 {
		return nil, errors.New("crop box is empty")
	}
	b := img.Bounds()
	w, h := float64(b.Dx()), float64(b.Dy())
	r := image.Rect(
		b.Min.X+int(math.Round(x0*w)), b.Min.Y+int(math.Round(y0*h)),
		b.Min.X+int(math.Round(x1*w)), b.Min.Y+int(math.Round(y1*h)),
	)
	if r.Empty() {
		return nil, errors.New("crop box is empty")
	}
	sub, ok := img.(interface {
		SubImage(image.Rectangle) image.Image
	})
	if !ok {
		return nil, errors.New("image type cannot be cropped")
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, sub.SubImage(r), &jpeg.Options{Quality: cropQuality}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
