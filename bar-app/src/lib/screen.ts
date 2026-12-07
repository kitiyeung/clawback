// Sends frames to the Bar, only what changed, one request at a time.
import { device } from "@shared/device";

/** One element as POST /api/display/draw takes it. */
export type Element = Record<string, unknown> & { id: string };

export interface Screen {
  /** Shows exactly these elements. Never throws; a request made while one is running is folded into the next. */
  draw(elements: Element[]): Promise<void>;
  /** Blinks the Bar's status LED once in this colour, with the next draw that sends anything. */
  blink(color: string): void;
  /** Forgets what was sent: the next draw clears the screen and sends everything again. */
  forget(): void;
}

export function createScreen(app: string, report: (err: unknown) => void): Screen {
  let shown = new Map<string, string>();
  let running = false;
  let pending: Element[] | null = null;
  /**
   * Set by forget(): the next frame clears the app's screen and sends everything. A frame already on its way when
   * the firmware cleared the screen can still land after the clear, so what is shown is not known until then.
   */
  let wipe = false;

  let led: string | null = null;

  const send = (elements: Element[]) => {
    const color = led;
    led = null;
    return device.DisplayDraw(color ? { application_name: app, priority: 50, elements, led_notification_color: color } : { application_name: app, priority: 50, elements });
  };

  async function once(elements: Element[]): Promise<void> {
    const fresh = wipe;
    wipe = false;
    if (fresh) {
      shown.clear();
      // Fails when nothing is left to clear (HTTP 400), which is what we want anyway.
      await device.DisplayClear({ application_name: app }).catch(() => undefined);
    }
    // Each element is serialised once per frame; the same strings become what was shown.
    const next = new Map<string, string>();
    const changed: Element[] = [];
    for (const e of elements) {
      const json = JSON.stringify(e);
      next.set(e.id, json);
      if (shown.get(e.id) !== json) changed.push(e);
    }
    const gone: string[] = [];
    shown.forEach((_v, id) => {
      if (!next.has(id)) gone.push(id);
    });
    try {
      if (gone.length > 0) await device.DisplayClear({ application_name: app, element_ids: gone });
      if (changed.length > 0) await send(changed);
    } catch (err) {
      // A delete of an id that is already gone fails as a whole, and an id can't change type: start from nothing.
      report(err);
      shown.clear();
      await device.DisplayClear({ application_name: app });
      if (elements.length > 0) await send(elements);
    }
    shown = next;
  }

  return {
    async draw(elements: Element[]): Promise<void> {
      pending = elements;
      if (running) return;
      running = true;
      while (pending) {
        const now = pending;
        pending = null;
        await once(now).catch(report);
      }
      running = false;
    },
    blink(color: string): void {
      led = color;
    },
    forget(): void {
      wipe = true;
    },
  };
}
