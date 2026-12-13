/*
 * The Pocket Link 2 carrier over the USB-C cable.
 *
 * The Tab5's USB-C port is the ESP32-P4's USB Serial/JTAG controller, one
 * CDC-ACM serial line (USB 303a:1001) that also carries the console log. A
 * Hub on the other end of the cable (a Linux laptop, a Mac, or a phone in USB
 * host mode) speaks framed packets on that line; log text stays plain UTF-8
 * between them.
 *
 * The link client (devices/services/link2.c) connects over TCP only, so this
 * module listens on 127.0.0.1:8628 and carries accepted connections over the
 * cable as OPEN, DATA, CREDIT and CLOSE packets. A Hub pairs a Tab5 over the
 * cable by sending a Link 2 pairing record (PAIR) whose address is 127.0.0.1,
 * and keeps the link client discovering it by sending its 64-byte Link 2
 * beacon (BEACON), delivered to the beacon socket from 127.0.0.1. While a Hub
 * answers on the cable, link_host_net_ready() holds without Wi-Fi.
 *
 * Packet: F5 50 type len16 payload crc16, little endian; the CRC is
 * CRC-16/CCITT-FALSE over type, length and payload. 0xF5 never occurs in
 * UTF-8 text, so a reader takes every byte outside a valid packet as log.
 *
 *   console -> hub  HELLO  link2_guest_status_json(), once a second
 *                   OPEN   conn u8, u32 window: the link client connected;
 *                          the hub keeps at most `window` DATA bytes in flight
 *                   DATA   conn u8, bytes
 *                   CLOSE  conn u8
 *                   CREDIT conn u8, u32: DATA bytes forwarded to loopback
 *   hub -> console  ATTACH (empty) once a second: a hub is on the cable
 *                   DATA, CLOSE as above
 *                   PAIR   JSON {"id":"<16-hex>","key":"<64-hex>","name":"...",
 *                                "port":8628}
 *                   BEACON 64-byte Pocket Link 2 beacon
 */

#include <errno.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "host_services.h"
#include "jscan.h"
#include "link2.h"
#include "link2_guest.h"
#include "link2_host.h"
#include "link2_proto.h"
#include "lwip/sockets.h"
#include "system_internal.h"

#define USB_LINK_PORT LINK2_PORT
#define USB_BEACON_PORT LINK2_BEACON_PORT
#define USB_MAX_PAYLOAD 2048
#define USB_ATTACH_TIMEOUT_US (3 * 1000 * 1000)
/* Ring buffers sit in internal RAM, which the Tab5 reserves for render strips,
 * PPA masks, JPEG DMA and the coprocessor link. Keep them compact and move
 * task stacks and packet scratch to PSRAM. */
#define USB_RX_BUFFER 6144
#define USB_TX_BUFFER 2560
/* DATA bytes the hub may have in flight toward the console: the driver drops
 * what does not fit its RX ring, so the window stays well below it. */
#define USB_DATA_WINDOW 4096
#define USB_CREDIT_STEP 1024
#define USB_TASK_CAPS (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)

enum {
  PKT_HELLO = 0x01,
  PKT_ATTACH = 0x02,
  PKT_OPEN = 0x10,
  PKT_DATA = 0x11,
  PKT_CLOSE = 0x12,
  PKT_CREDIT = 0x13,
  PKT_PAIR = 0x20,
  PKT_BEACON = 0x21,
};

static const char *TAG = "usb_link";
static SemaphoreHandle_t tx_lock;
static _Atomic int64_t attached_at;
static _Atomic int client_fd = -1;
static _Atomic uint8_t conn_id;
static size_t credit_owed;
static uint8_t credit_conn;
static EXT_RAM_BSS_ATTR uint8_t tx_packet[USB_MAX_PAYLOAD + 7];
static int beacon_fd = -1;

static uint16_t crc16(const uint8_t *bytes, size_t length, uint16_t crc) {
  for (size_t i = 0; i < length; i++) {
    crc ^= (uint16_t)bytes[i] << 8;
    for (int bit = 0; bit < 8; bit++)
      crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021)
                           : (uint16_t)(crc << 1);
  }
  return crc;
}

static bool is_hex(const char *s, size_t expected) {
  if (strlen(s) != expected)
    return false;
  for (size_t i = 0; i < expected; i++) {
    const char c = s[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')))
      return false;
  }
  return true;
}

/* One packet in one driver write, so log lines written meanwhile land
 * before or after it, never inside. */
static bool send_packet(uint8_t type, uint8_t conn, bool with_conn,
                        const void *payload, size_t length) {
  size_t body = length + (with_conn ? 1 : 0);
  if (body > USB_MAX_PAYLOAD)
    return false;
  xSemaphoreTake(tx_lock, portMAX_DELAY);
  uint8_t *p = tx_packet;
  p[0] = 0xF5;
  p[1] = 0x50;
  p[2] = type;
  p[3] = (uint8_t)(body & 0xff);
  p[4] = (uint8_t)(body >> 8);
  size_t at = 5;
  if (with_conn)
    p[at++] = conn;
  if (length > 0)
    memcpy(p + at, payload, length);
  at += length;
  uint16_t crc = crc16(p + 2, 3 + body, 0xFFFF);
  p[at++] = (uint8_t)(crc & 0xff);
  p[at++] = (uint8_t)(crc >> 8);
  size_t sent = 0;
  while (sent < at) {
    int n =
        usb_serial_jtag_write_bytes(p + sent, at - sent, pdMS_TO_TICKS(200));
    if (n <= 0)
      break;
    sent += (size_t)n;
  }
  xSemaphoreGive(tx_lock);
  return sent == at;
}

bool usb_link_attached(void) {
  int64_t at = atomic_load(&attached_at);
  return at != 0 && esp_timer_get_time() - at < USB_ATTACH_TIMEOUT_US;
}

static void close_client(bool tell) {
  int fd = atomic_exchange(&client_fd, -1);
  if (fd >= 0) {
    shutdown(fd, SHUT_RDWR);
    close(fd);
    if (tell)
      send_packet(PKT_CLOSE, atomic_load(&conn_id), true, NULL, 0);
  }
}

// ---------------------------------------------------------------------------
// Hub packets
// ---------------------------------------------------------------------------

typedef struct {
  const char *json;
  size_t length;
  bool ok;
} PairJob;

static bool write_text_file(const char *path, const char *text, size_t length) {
  FILE *f = fopen(path, "wb");
  if (f == NULL)
    return false;
  const bool ok = fwrite(text, 1, length, f) == length;
  return fclose(f) == 0 && ok;
}

static void pair_job(void *argument) {
  PairJob *job = argument;
  job->ok = false;
  Link2 *client = link2_host_client();
  const char *dir = link_host_directory();
  if (client == NULL || dir == NULL || dir[0] == '\0')
    return;

  JsonSpan obj = json_span(job->json, job->length);
  char id[LINK2_ID_HEX + 2] = "";
  char key[LINK2_KEY_BYTES * 2 + 2] = "";
  char name[LINK2_NAME_BYTES + 1] = "";
  uint64_t port = USB_LINK_PORT;

  if (!json_find_string(obj, "id", id, sizeof id) ||
      !is_hex(id, LINK2_ID_HEX) ||
      !json_find_string(obj, "key", key, sizeof key) ||
      !is_hex(key, LINK2_KEY_BYTES * 2) ||
      !json_find_string(obj, "name", name, sizeof name) || name[0] == '\0')
    return;
  if (json_find_u64(obj, "port", &port) && (port == 0 || port > 65535))
    return;

  char text[384];
  size_t text_len = link2_format_key_file(text, sizeof text, key, name,
                                          "127.0.0.1", (uint16_t)port);
  if (text_len == 0)
    return;

  char path[256];
  mkdir(dir, 0777);
  snprintf(path, sizeof path, "%s/companions", dir);
  mkdir(path, 0777);

  snprintf(path, sizeof path, "%s/companions/%s.last", dir, id);
  remove(path);

  snprintf(path, sizeof path, "%s/companions/%s.txt", dir, id);
  if (!write_text_file(path, text, text_len))
    return;

  link2_reload(client);
  job->ok = true;
}

static void deliver_beacon(const uint8_t *bytes, size_t length) {
  /* While a USB Link 2 TCP session is already open, the client does not follow
   * beacons; skip the loopback UDP traffic to keep frame latency steady. */
  if (atomic_load(&client_fd) >= 0)
    return;
  if (beacon_fd < 0) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0)
      return;
    struct sockaddr_in from = {.sin_family = AF_INET,
                               .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
                               .sin_port = 0};
    if (bind(fd, (struct sockaddr *)&from, sizeof from) != 0) {
      close(fd);
      return;
    }
    beacon_fd = fd;
  }
  struct sockaddr_in to = {.sin_family = AF_INET,
                           .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
                           .sin_port = htons(USB_BEACON_PORT)};
  if (sendto(beacon_fd, bytes, length, 0, (struct sockaddr *)&to, sizeof to) <
      0) {
    close(beacon_fd);
    beacon_fd = -1;
  }
}

static void packet(uint8_t type, const uint8_t *payload, size_t length) {
  atomic_store(&attached_at, esp_timer_get_time());
  switch (type) {
  case PKT_ATTACH:
    break;
  case PKT_DATA: {
    if (length < 1 || payload[0] != atomic_load(&conn_id))
      break;
    int fd = atomic_load(&client_fd);
    size_t at = 1;
    int waited_ms = 0;
    while (fd >= 0 && at < length && atomic_load(&client_fd) == fd) {
      ssize_t n = send(fd, payload + at, length - at, MSG_DONTWAIT);
      if (n > 0) {
        at += (size_t)n;
        waited_ms = 0;
        continue;
      }
      if (n < 0 &&
          (errno == ENOMEM || errno == EAGAIN || errno == EWOULDBLOCK) &&
          waited_ms < 10000) {
        vTaskDelay(pdMS_TO_TICKS(2));
        waited_ms += 2;
        continue;
      }
      ESP_LOGW(TAG, "loopback send: errno %d", errno);
      close_client(true);
      break;
    }
    if (credit_conn != payload[0]) {
      credit_conn = payload[0];
      credit_owed = 0;
    }
    credit_owed += length - 1;
    if (credit_owed >= USB_CREDIT_STEP) {
      uint8_t grant[4] = {(uint8_t)credit_owed, (uint8_t)(credit_owed >> 8),
                          (uint8_t)(credit_owed >> 16),
                          (uint8_t)(credit_owed >> 24)};
      send_packet(PKT_CREDIT, payload[0], true, grant, sizeof grant);
      credit_owed = 0;
    }
    break;
  }
  case PKT_CLOSE:
    if (length >= 1 && payload[0] == atomic_load(&conn_id))
      close_client(false);
    break;
  case PKT_PAIR: {
    PairJob job = {.json = (const char *)payload, .length = length};
    system_run(pair_job, &job);
    ESP_LOGI(TAG, "cable pairing: %s", job.ok ? "saved" : "refused");
    break;
  }
  case PKT_BEACON:
    deliver_beacon(payload, length);
    break;
  default:
    break;
  }
}

static void rx_task(void *unused) {
  (void)unused;
  static EXT_RAM_BSS_ATTR uint8_t chunk[512];
  static EXT_RAM_BSS_ATTR uint8_t body[USB_MAX_PAYLOAD + 2];
  enum { WAIT_F5, WAIT_50, TYPE, LEN0, LEN1, BODY } state = WAIT_F5;
  uint8_t type = 0;
  size_t length = 0;
  size_t got = 0;
  for (;;) {
    int n = usb_serial_jtag_read_bytes(chunk, sizeof chunk, pdMS_TO_TICKS(200));
    if (n <= 0)
      continue;
    for (int i = 0; i < n; i++) {
      uint8_t b = chunk[i];
      switch (state) {
      case WAIT_F5:
        if (b == 0xF5)
          state = WAIT_50;
        break;
      case WAIT_50:
        state = b == 0x50 ? TYPE : (b == 0xF5 ? WAIT_50 : WAIT_F5);
        break;
      case TYPE:
        type = b;
        state = LEN0;
        break;
      case LEN0:
        length = b;
        state = LEN1;
        break;
      case LEN1:
        length |= (size_t)b << 8;
        got = 0;
        state = length > USB_MAX_PAYLOAD ? WAIT_F5 : BODY;
        break;
      case BODY:
        body[got++] = b;
        if (got == length + 2) {
          uint8_t head[3] = {type, (uint8_t)(length & 0xff),
                             (uint8_t)(length >> 8)};
          uint16_t crc = crc16(body, length, crc16(head, 3, 0xFFFF));
          if ((uint16_t)(body[length] | (body[length + 1] << 8)) == crc)
            packet(type, body, length);
          state = WAIT_F5;
        }
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The loopback listener the Link 2 client connects to
// ---------------------------------------------------------------------------

static void relay_task(void *unused) {
  (void)unused;
  static EXT_RAM_BSS_ATTR uint8_t buffer[USB_MAX_PAYLOAD - 1];
  int listener = -1;
  for (;;) {
    if (listener < 0) {
      listener = socket(AF_INET, SOCK_STREAM, 0);
      int reuse = 1;
      setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse);
      struct sockaddr_in address = {.sin_family = AF_INET,
                                    .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
                                    .sin_port = htons(USB_LINK_PORT)};
      if (listener < 0 ||
          bind(listener, (struct sockaddr *)&address, sizeof address) != 0 ||
          listen(listener, 1) != 0) {
        ESP_LOGW(TAG, "loopback listener: errno %d", errno);
        if (listener >= 0)
          close(listener);
        listener = -1;
        vTaskDelay(pdMS_TO_TICKS(1000));
        continue;
      }
    }
    int fd = accept(listener, NULL, NULL);
    if (fd < 0) {
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    if (!usb_link_attached()) {
      close(fd);
      continue;
    }
    close_client(true);
    int nodelay = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof nodelay);
    uint8_t id = (uint8_t)(atomic_load(&conn_id) + 1);
    atomic_store(&conn_id, id);
    atomic_store(&client_fd, fd);
    const uint8_t window[4] = {(uint8_t)USB_DATA_WINDOW,
                               (uint8_t)(USB_DATA_WINDOW >> 8), 0, 0};
    send_packet(PKT_OPEN, id, true, window, sizeof window);
    for (;;) {
      ssize_t n = recv(fd, buffer, sizeof buffer, 0);
      if (n <= 0 || atomic_load(&client_fd) != fd)
        break;
      if (!send_packet(PKT_DATA, id, true, buffer, (size_t)n))
        break;
    }
    if (atomic_load(&client_fd) == fd)
      close_client(true);
  }
}

typedef struct {
  char json[USB_MAX_PAYLOAD];
  size_t length;
} StatusJob;

static void status_job(void *argument) {
  StatusJob *job = argument;
  const char *json = link2_guest_status_json();
  job->length = json ? strnlen(json, sizeof job->json) : 0;
  memcpy(job->json, json ? json : "", job->length);
}

static void hello_task(void *unused) {
  (void)unused;
  static EXT_RAM_BSS_ATTR StatusJob job;
  for (;;) {
    /* Once the Hub has an open Link 2 TCP session over the cable, it already
     * knows this device and receives live status over Link 2; skip HELLO so we
     * do not preempt the render loop on pocket_sys every second. */
    if (atomic_load(&client_fd) < 0) {
      system_run(status_job, &job);
      send_packet(PKT_HELLO, 0, false, job.json, job.length);
    }
    vTaskDelay(pdMS_TO_TICKS(1000));
  }
}

typedef struct {
  SemaphoreHandle_t done;
  esp_err_t err;
} InstallJob;

/* Drivers allocate their interrupts on the core that installs them. Install
 * USB Serial/JTAG on core 1 so its ISR stays off core 0 (runner and display).
 */
static void install_driver_task(void *argument) {
  InstallJob *job = argument;
  usb_serial_jtag_driver_config_t config = {.rx_buffer_size = USB_RX_BUFFER,
                                            .tx_buffer_size = USB_TX_BUFFER};
  job->err = usb_serial_jtag_driver_install(&config);
  if (job->err == ESP_OK || job->err == ESP_ERR_INVALID_STATE)
    usb_serial_jtag_vfs_use_driver();
  xSemaphoreGive(job->done);
  vTaskDelete(NULL);
}

void usb_link_start(void) {
  if (tx_lock != NULL)
    return;
  esp_err_t netif = esp_netif_init();
  if (netif != ESP_OK) {
    ESP_LOGW(TAG, "esp_netif_init: %s", esp_err_to_name(netif));
    return;
  }
  tx_lock = xSemaphoreCreateMutex();
  InstallJob job = {.done = xSemaphoreCreateBinary(), .err = ESP_FAIL};
  if (job.done == NULL ||
      xTaskCreatePinnedToCore(install_driver_task, "usb_jtag_init", 3072, &job,
                              2, NULL, 1) != pdPASS) {
    if (job.done != NULL)
      vSemaphoreDelete(job.done);
    ESP_LOGW(TAG, "USB Serial/JTAG driver: could not start init task");
    return;
  }
  xSemaphoreTake(job.done, portMAX_DELAY);
  vSemaphoreDelete(job.done);
  if (job.err != ESP_OK && job.err != ESP_ERR_INVALID_STATE) {
    ESP_LOGW(TAG, "USB Serial/JTAG driver: %s", esp_err_to_name(job.err));
    return;
  }
  xTaskCreatePinnedToCoreWithCaps(rx_task, "usb_link_rx", 4096, NULL, 2, NULL,
                                  1, USB_TASK_CAPS);
  xTaskCreatePinnedToCoreWithCaps(relay_task, "usb_link", 4096, NULL, 2, NULL,
                                  1, USB_TASK_CAPS);
  xTaskCreatePinnedToCoreWithCaps(hello_task, "usb_hello", 3072, NULL, 1, NULL,
                                  1, USB_TASK_CAPS);
  ESP_LOGI(TAG, "Pocket Link 2 over USB-C on 127.0.0.1:%d", USB_LINK_PORT);
}
