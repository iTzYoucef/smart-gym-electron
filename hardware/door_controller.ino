/*
 * Smart Gym Management System — Door / Turnstile Relay Controller
 * Compatible with Arduino Uno / Nano / Mega & ESP32 (via USB Serial)
 *
 * Wiring:
 *   - Pin 7 -> Relay Module IN (Active HIGH; change RELAY_ACTIVE if using Active LOW)
 *   - Pin 8 -> Green Status LED (with 220 ohm resistor to GND)
 *   - USB   -> Connected to Gym PC at 9600 baud
 */

const int RELAY_PIN = 7;
const int LED_PIN   = 8;

// Set to LOW if your relay module triggers on a LOW signal
const int RELAY_ACTIVE   = HIGH;
const int RELAY_INACTIVE = LOW;

const unsigned long DEFAULT_UNLOCK_DURATION_MS = 4000; // 4 seconds
const unsigned long MAX_UNLOCK_DURATION_MS = 30000;
unsigned long unlockDurationMs = DEFAULT_UNLOCK_DURATION_MS;

String inputBuffer = "";
bool isUnlocked = false;
unsigned long unlockStartTime = 0;

void setup() {
  Serial.begin(9600);

  pinMode(RELAY_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);

  // Ensure door starts locked
  digitalWrite(RELAY_PIN, RELAY_INACTIVE);
  digitalWrite(LED_PIN, LOW);

  Serial.println("SMART_GYM_DOOR_READY");
}

void triggerUnlock() {
  digitalWrite(RELAY_PIN, RELAY_ACTIVE);
  digitalWrite(LED_PIN, HIGH);
  isUnlocked = true;
  unlockStartTime = millis();
  Serial.println("DOOR_UNLOCKED");
}

void lockDoor() {
  digitalWrite(RELAY_PIN, RELAY_INACTIVE);
  digitalWrite(LED_PIN, LOW);
  isUnlocked = false;
  Serial.println("DOOR_LOCKED");
}

void loop() {
  // Read incoming Serial commands from Electron Main Process
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      inputBuffer.trim();
      if (inputBuffer.equalsIgnoreCase("OPEN")) {
        unlockDurationMs = DEFAULT_UNLOCK_DURATION_MS;
        triggerUnlock();
      } else if (inputBuffer.startsWith("OPEN:")) {
        long seconds = inputBuffer.substring(5).toInt();
        if (seconds >= 1 && seconds <= 30) {
          unlockDurationMs = (unsigned long)seconds * 1000UL;
          triggerUnlock();
        }
      }
      inputBuffer = "";
    } else {
      inputBuffer += c;
    }
  }

  // Non-blocking auto-lock after 4 seconds
  if (isUnlocked && (millis() - unlockStartTime >= unlockDurationMs)) {
    lockDoor();
  }
}
