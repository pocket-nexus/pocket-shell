/* SPDX-License-Identifier: GPL-3.0-or-later */
/* The capabilities the Tab5's program provides through objects in a QuickJS
 * realm: X("capability") each. A native guest has no realm, so an application
 * whose plan has one of them runs as bytecode. native/build.ts refuses to
 * compile it and the program refuses to load it by this list. */
X("audio.capture")
X("audio.pcm")
X("camera.photo")
X("camera.qr")
X("data.fs")
X("link.companion")
X("media.playback")
X("system.device")
X("system.wifi")
