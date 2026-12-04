import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface SettingsOption {
  value: string;
  label: string;
}

const VIEWPORT_GUTTER = 8;
const MENU_GAP = 5;

export default function SettingsDropdown({ label, name, value, options, onChange, className }: {
  label: string;
  name: string;
  value: string;
  options: readonly SettingsOption[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selectedIndex = options.findIndex(option => option.value === value);

  function positionMenu() {
    const button = trigger.current;
    const list = menu.current;
    if (!button || !list) return;
    const { top, bottom, left, width } = button.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const popupWidth = Math.min(Math.max(width, 210), viewportWidth - VIEWPORT_GUTTER * 2);
    const below = viewportHeight - bottom - MENU_GAP - VIEWPORT_GUTTER;
    const above = top - MENU_GAP - VIEWPORT_GUTTER;
    list.style.width = popupWidth + 'px';
    const desiredHeight = Math.min(list.scrollHeight + 2, 260);
    const placeBelow = below >= desiredHeight || below >= above;
    const availableHeight = Math.max(0, placeBelow ? below : above);
    list.style.maxHeight = Math.min(260, availableHeight) + 'px';
    list.style.left = Math.max(VIEWPORT_GUTTER, Math.min(left, viewportWidth - popupWidth - VIEWPORT_GUTTER)) + 'px';
    list.style.top = placeBelow ? (bottom + MENU_GAP) + 'px' : 'auto';
    list.style.bottom = placeBelow ? 'auto' : (viewportHeight - top + MENU_GAP) + 'px';
  }

  useLayoutEffect(() => {
    const list = menu.current;
    const button = trigger.current;
    if (!list || !button) return;
    list.setAttribute('popover', 'auto');
    button.setAttribute('popovertarget', list.id);
    const sync = () => setOpen(list.matches(':popover-open'));
    list.addEventListener('toggle', sync);
    return () => list.removeEventListener('toggle', sync);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    function reposition(event: Event) {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      positionMenu();
    }
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  function show(index: number) {
    if (!options.length || !menu.current) return;
    setActiveIndex(index);
    menu.current.showPopover();
    positionMenu();
    setOpen(true);
  }

  function close() {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
    setOpen(false);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    close();
    trigger.current?.focus({ preventScroll: true });
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        if (!open) show(selectedIndex >= 0 ? selectedIndex : step === 1 ? 0 : options.length - 1);
        else setActiveIndex(index => (index + step + options.length) % options.length);
        break;
      }
      case 'Home':
      case 'End': {
        event.preventDefault();
        const edge = event.key === 'Home' ? 0 : options.length - 1;
        if (open) setActiveIndex(edge);
        else show(edge);
        break;
      }
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (open) choose(activeIndex);
        else show(Math.max(0, selectedIndex));
        break;
      case 'Escape':
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      case 'Tab':
        if (open) close();
        break;
    }
  }

  return <div className={className ? 'settings-dropdown ' + className : 'settings-dropdown'}>
    <span className="settings-dropdown-label" id={id + '-label'}>{label}</span>
    <button className="settings-dropdown-trigger" type="button" ref={trigger} role="combobox" data-setting={name}
      aria-labelledby={id + '-label'} aria-expanded={open} aria-controls={id + '-list'}
      aria-activedescendant={open ? id + '-option-' + activeIndex : undefined}
      onClick={event => {
        event.preventDefault();
        if (menu.current?.matches(':popover-open')) close();
        else show(Math.max(0, selectedIndex));
      }} onKeyDown={handleKey}>
      <span>{options[selectedIndex]?.label ?? value}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    <div className="settings-dropdown-menu" ref={menu} id={id + '-list'} role="listbox" aria-labelledby={id + '-label'}>
      {options.map((option, index) => <div className="settings-dropdown-option" key={option.value}
        id={id + '-option-' + index} role="option" aria-selected={option.value === value} data-active={open && activeIndex === index}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
        <span>{option.label}</span>
        {option.value === value && <Check size={15} aria-hidden="true" />}
      </div>)}
    </div>
  </div>;
}
