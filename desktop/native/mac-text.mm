// 15.1: the text in a picture, read on this Mac by Apple's Vision (the screenshot editor's Copy text; desktop/shot-text-worker.cjs calls it in a short-lived process of its own).
// Nothing leaves the computer. Vision is loaded at the first call, never with Acira: a start pays nothing for it.
#import <Cocoa/Cocoa.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#include "mac-text.h"
#include <vector>

static const size_t kRows = 2400, kOverlap = 240;   // a tall page is read in pieces of this many rows (whole, its small letters would be scaled away); each piece also sees a little of the next

static bool LoadVision() {
  static dispatch_once_t once; static BOOL loaded = NO;
  dispatch_once(&once, ^{ loaded = [[NSBundle bundleWithPath:@"/System/Library/Frameworks/Vision.framework"] load] && NSClassFromString(@"VNRecognizeTextRequest") != nil; });
  return loaded;
}

struct Line { NSString *text; double x, y, width, height; };   // in parts of the whole picture, from its top left corner

static bool ReadPiece(bool quick, CGImageRef piece, double top, double rows, double height, double from, double to, std::vector<Line> &lines) {
  VNRecognizeTextRequest *request = [[NSClassFromString(@"VNRecognizeTextRequest") alloc] init];
  request.recognitionLevel = quick ? VNRequestTextRecognitionLevelFast : VNRequestTextRecognitionLevelAccurate; request.usesLanguageCorrection = YES;
  if (@available(macOS 13.0, *)) request.automaticallyDetectsLanguage = YES;
  VNImageRequestHandler *handler = [[NSClassFromString(@"VNImageRequestHandler") alloc] initWithCGImage:piece options:@{}];
  NSError *error = nil; if (![handler performRequests:@[request] error:&error]) return false;
  for (VNRecognizedTextObservation *found in request.results) {
    VNRecognizedText *best = [found topCandidates:1].firstObject; if (!best || best.confidence < (quick ? .5 : .3) || !best.string.length) continue;
    const CGRect box = found.boundingBox; const double y = top + (1 - box.origin.y - box.size.height) * rows, h = box.size.height * rows, middle = y + h / 2;
    if (middle < from || middle >= to) continue;   // a line in the shared strip belongs to the piece that holds its middle
    lines.push_back({best.string, box.origin.x, y / height, box.size.width, h / height});
  }
  return true;
}

static napi_value Number(napi_env env, double value) { napi_value out; napi_create_double(env, value, &out); return out; }

/** readText(png, quick): [{text, x, y, width, height}], or null when it could not be read. `quick`: the small reader, ready at once and less exact. */
static napi_value ReadText(napi_env env, napi_callback_info info) {
  size_t count = 2; napi_value args[2], none; napi_get_cb_info(env, info, &count, args, nullptr, nullptr); napi_get_null(env, &none); const napi_value arg = args[0]; bool quick = false; if (count > 1) napi_get_value_bool(env, args[1], &quick);
  void *data = nullptr; size_t length = 0; bool typed = false; if (count < 1 || napi_is_buffer(env, arg, &typed) != napi_ok || !typed || napi_get_buffer_info(env, arg, &data, &length) != napi_ok || !length) return none;
  @autoreleasepool {
    if (!LoadVision()) return none;
    NSData *bytes = [NSData dataWithBytesNoCopy:data length:length freeWhenDone:NO];
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)bytes, nullptr); if (!source) return none;
    CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)@{(__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES}); CFRelease(source); if (!image) return none;
    const size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image); std::vector<Line> lines; bool ok = width > 0 && height > 0;
    for (size_t top = 0; ok && top < height;) {
      const bool last = top + kRows + kOverlap >= height; const size_t rows = last ? height - top : kRows + kOverlap;
      @autoreleasepool {
        CGImageRef piece = CGImageCreateWithImageInRect(image, CGRectMake(0, top, width, rows));
        ok = piece && ReadPiece(quick, piece, top, rows, height, top ? top + kOverlap / 2.0 : 0, last ? height + 1.0 : top + kRows + kOverlap / 2.0, lines); if (piece) CGImageRelease(piece);
      }
      if (last) break; top += kRows;
    }
    CGImageRelease(image); if (!ok) return none;
    napi_value list; napi_create_array_with_length(env, lines.size(), &list); uint32_t i = 0;
    for (const Line &line : lines) {
      napi_value item, text; napi_create_object(env, &item); const char *utf8 = line.text.UTF8String; napi_create_string_utf8(env, utf8 ? utf8 : "", NAPI_AUTO_LENGTH, &text);
      napi_set_named_property(env, item, "text", text); napi_set_named_property(env, item, "x", Number(env, line.x)); napi_set_named_property(env, item, "y", Number(env, line.y));
      napi_set_named_property(env, item, "width", Number(env, line.width)); napi_set_named_property(env, item, "height", Number(env, line.height)); napi_set_element(env, list, i++, item);
    }
    return list;
  }
}

void InstallMacText(napi_env env, napi_value exports) { napi_value read; napi_create_function(env, "readText", NAPI_AUTO_LENGTH, ReadText, nullptr, &read); napi_set_named_property(env, exports, "readText", read); }
