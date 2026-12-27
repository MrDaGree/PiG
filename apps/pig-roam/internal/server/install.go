// SPDX-License-Identifier: MIT

package server

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"sync"
)

// Product presentation for the standalone Roam coordinator.
func (s *Server) handleManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/manifest+json")
	w.Write([]byte(`{"name":"PiG Roam","short_name":"PiG Roam","start_url":"/","scope":"/","display":"standalone","background_color":"#101c1a","theme_color":"#101c1a","icons":[{"src":"/roam-192.png","sizes":"192x192","type":"image/png"},{"src":"/roam-512.png","sizes":"512x512","type":"image/png"}]}`))
}

func installIcon(size int) http.HandlerFunc {
	icon := sync.OnceValues(func() ([]byte, error) {
		file, err := staticFS.Open("static/logo.png")
		if err != nil {
			return nil, err
		}
		defer file.Close()
		src, err := png.Decode(file)
		if err != nil {
			return nil, err
		}
		dst := image.NewNRGBA(image.Rect(0, 0, size, size))
		for y := range size {
			for x := range size {
				dst.Set(x, y, src.At(x*src.Bounds().Dx()/size, y*src.Bounds().Dy()/size))
			}
		}
		var buf bytes.Buffer
		err = png.Encode(&buf, dst)
		return buf.Bytes(), err
	})
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := icon()
		if err != nil {
			http.Error(w, "icon unavailable", 500)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(data)
	}
}

var smallIcon = installIcon(192)
var largeIcon = installIcon(512)

func (s *Server) handleSmallIcon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	smallIcon(w, r)
}

func (s *Server) handleLargeIcon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	largeIcon(w, r)
}
