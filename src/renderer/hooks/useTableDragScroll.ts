import { useEffect } from 'react';

const controls =
  'a, button, input, textarea, select, label, [contenteditable="true"], [role="button"], [role="checkbox"], [role="slider"], [role="switch"], [draggable="true"]';

/** 为横向溢出的 Ant Design 表格提供鼠标拖动，包含抽屉中的表格。 */
export function useTableDragScroll(): void {
  useEffect(() => {
    let drag: { body: HTMLElement; pointerId: number; x: number; y: number; left: number; moved: boolean } | null = null;
    let suppressClick = false;

    const findBody = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      const container = target.closest<HTMLElement>('.ant-table-container');
      const body = container?.querySelector<HTMLElement>('.ant-table-body, .ant-table-content');
      const overflow = Boolean(body && body.scrollWidth > body.clientWidth + 1);
      container?.toggleAttribute('data-table-drag-scroll', overflow);
      return overflow ? (body ?? null) : null;
    };
    const finish = (): void => {
      drag = null;
      document.documentElement.removeAttribute('data-table-dragging');
    };
    const onOver = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse' && !drag) findBody(event.target);
    };
    const onDown = (event: PointerEvent): void => {
      suppressClick = false;
      finish();
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      if (!(event.target instanceof Element) || event.target.closest(controls)) return;
      const body = findBody(event.target);
      if (!body) return;
      drag = { body, pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: body.scrollLeft, moved: false };
      // 避免拖动时选中文字；未超过阈值的普通点击仍交给表头和行处理。
      event.preventDefault();
    };
    const onMove = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!(event.buttons & 1) || !drag.body.isConnected) {
        finish();
        return;
      }
      const dx = event.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(dx) < 6) return;
        if (Math.abs(event.clientY - drag.y) > Math.abs(dx)) {
          finish();
          return;
        }
        drag.moved = true;
        suppressClick = true;
        document.documentElement.setAttribute('data-table-dragging', '');
      }
      event.preventDefault();
      drag.body.scrollLeft = drag.left - dx;
    };
    const onUp = (event: PointerEvent): void => {
      if (event.pointerId === drag?.pointerId) finish();
    };
    const onClick = (event: MouseEvent): void => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.addEventListener('pointerover', onOver, { passive: true });
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointermove', onMove, { capture: true, passive: false });
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('blur', finish);
    return () => {
      finish();
      document
        .querySelectorAll('[data-table-drag-scroll]')
        .forEach((element) => element.removeAttribute('data-table-drag-scroll'));
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('blur', finish);
    };
  }, []);
}
