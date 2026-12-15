/*
 * Icons from the Iconoir set (MIT licence, https://iconoir.com), fetched through
 * https://icons.leularia.com and stored here so nothing loads from another
 * origin at runtime. One line weight (1.5) everywhere.
 *
 * Icons are decorative by default: the words beside them carry the meaning.
 * Pass aria-label on the rare icon that stands alone.
 */
import * as React from 'react'

type IconProps = React.SVGProps<SVGSVGElement>

function make(name: string, body: React.ReactNode) {
  function Icon({ className, ...props }: IconProps) {
    const labelled = Boolean(props['aria-label'])
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        fill="none"
        strokeWidth={1.5}
        role={labelled ? 'img' : undefined}
        aria-hidden={labelled ? undefined : true}
        focusable="false"
        className={className ? `icon ${className}` : 'icon'}
        {...props}
      >
        {body}
      </svg>
    )
  }
  Icon.displayName = name
  return Icon
}

export const Check = make('Check', <><path d="M5 13L9 17L19 7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Refresh = make('Refresh', <><path d="M21.8883 13.5C21.1645 18.3113 17.013 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C16.1006 2 19.6248 4.46819 21.1679 8" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M17 8H21.4C21.7314 8 22 7.73137 22 7.4V3" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const WarningTriangle = make('WarningTriangle', <><path d="M20.0429 21H3.95705C2.41902 21 1.45658 19.3364 2.22324 18.0031L10.2662 4.01533C11.0352 2.67792 12.9648 2.67791 13.7338 4.01532L21.7768 18.0031C22.5434 19.3364 21.581 21 20.0429 21Z" stroke="currentColor" strokeLinecap="round"/><path d="M12 9V13" stroke="currentColor" strokeLinecap="round"/><path d="M12 17.01L12.01 16.9989" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const ArrowRight = make('ArrowRight', <><path d="M3 12L21 12M21 12L12.5 3.5M21 12L12.5 20.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Trash = make('Trash', <><path d="M20 9L18.005 20.3463C17.8369 21.3026 17.0062 22 16.0353 22H7.96474C6.99379 22 6.1631 21.3026 5.99496 20.3463L4 9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M21 6L15.375 6M3 6L8.625 6M8.625 6V4C8.625 2.89543 9.52043 2 10.625 2H13.375C14.4796 2 15.375 2.89543 15.375 4V6M8.625 6L15.375 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Plus = make('Plus', <><path d="M6 12H12M18 12H12M12 12V6M12 12V18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const WarningCircle = make('WarningCircle', <><path d="M12 7L12 13" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 17.01L12.01 16.9989" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Upload = make('Upload', <><path d="M6 20L18 20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 16V4M12 4L15.5 7.5M12 4L8.5 7.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Download = make('Download', <><path d="M6 20L18 20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 4V16M12 16L15.5 12.5M12 16L8.5 12.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const SunLight = make('SunLight', <><path d="M12 18C15.3137 18 18 15.3137 18 12C18 8.68629 15.3137 6 12 6C8.68629 6 6 8.68629 6 12C6 15.3137 8.68629 18 12 18Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M22 12L23 12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 2V1" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 23V22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M20 20L19 19" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M20 4L19 5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M4 20L5 19" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M4 4L5 5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M1 12L2 12" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const HalfMoon = make('HalfMoon', <><path d="M3 11.5066C3 16.7497 7.25034 21 12.4934 21C16.2209 21 19.4466 18.8518 21 15.7259C12.4934 15.7259 8.27411 11.5066 8.27411 3C5.14821 4.55344 3 7.77915 3 11.5066Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Computer = make('Computer', <><path d="M2 21L17 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M21 21L22 21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M2 16.4V3.6C2 3.26863 2.26863 3 2.6 3H21.4C21.7314 3 22 3.26863 22 3.6V16.4C22 16.7314 21.7314 17 21.4 17H2.6C2.26863 17 2 16.7314 2 16.4Z" stroke="currentColor" strokeWidth="1.5"/></>)
export const Settings = make('Settings', <><path d="M12 15C13.6569 15 15 13.6569 15 12C15 10.3431 13.6569 9 12 9C10.3431 9 9 10.3431 9 12C9 13.6569 10.3431 15 12 15Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M19.6224 10.3954L18.5247 7.7448L20 6L18 4L16.2647 5.48295L13.5578 4.36974L12.9353 2H10.981L10.3491 4.40113L7.70441 5.51596L6 4L4 6L5.45337 7.78885L4.3725 10.4463L2 11V13L4.40111 13.6555L5.51575 16.2997L4 18L6 20L7.79116 18.5403L10.397 19.6123L11 22H13L13.6045 19.6132L16.2551 18.5155C16.6969 18.8313 18 20 18 20L20 18L18.5159 16.2494L19.6139 13.598L21.9999 12.9772L22 11L19.6224 10.3954Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Play = make('Play', <><path d="M6.90588 4.53682C6.50592 4.2998 6 4.58808 6 5.05299V18.947C6 19.4119 6.50592 19.7002 6.90588 19.4632L18.629 12.5162C19.0211 12.2838 19.0211 11.7162 18.629 11.4838L6.90588 4.53682Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Pause = make('Pause', <><path d="M6 18.4V5.6C6 5.26863 6.26863 5 6.6 5H9.4C9.73137 5 10 5.26863 10 5.6V18.4C10 18.7314 9.73137 19 9.4 19H6.6C6.26863 19 6 18.7314 6 18.4Z" stroke="currentColor" strokeWidth="1.5"/><path d="M14 18.4V5.6C14 5.26863 14.2686 5 14.6 5H17.4C17.7314 5 18 5.26863 18 5.6V18.4C18 18.7314 17.7314 19 17.4 19H14.6C14.2686 19 14 18.7314 14 18.4Z" stroke="currentColor" strokeWidth="1.5"/></>)
export const Minus = make('Minus', <><path d="M6 12H18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Playlist = make('Playlist', <><path d="M2 11L16 11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M2 17L13 17" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M2 5L20 5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M20 18.5C20 19.3284 19.3284 20 18.5 20C17.6716 20 17 19.3284 17 18.5C17 17.6716 17.6716 17 18.5 17C19.3284 17 20 17.6716 20 18.5ZM20 18.5V10.6C20 10.2686 20.2686 10 20.6 10H22" stroke="currentColor" strokeLinecap="round"/></>)
export const MoreHoriz = make('MoreHoriz', <><path d="M20 12.5C20.2761 12.5 20.5 12.2761 20.5 12C20.5 11.7239 20.2761 11.5 20 11.5C19.7239 11.5 19.5 11.7239 19.5 12C19.5 12.2761 19.7239 12.5 20 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 12.5C12.2761 12.5 12.5 12.2761 12.5 12C12.5 11.7239 12.2761 11.5 12 11.5C11.7239 11.5 11.5 11.7239 11.5 12C11.5 12.2761 11.7239 12.5 12 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M4 12.5C4.27614 12.5 4.5 12.2761 4.5 12C4.5 11.7239 4.27614 11.5 4 11.5C3.72386 11.5 3.5 11.7239 3.5 12C3.5 12.2761 3.72386 12.5 4 12.5Z" fill="currentColor" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const NavArrowDown = make('NavArrowDown', <><path d="M6 9L12 15L18 9" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const NavArrowRight = make('NavArrowRight', <><path d="M9 6L15 12L9 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const NavArrowLeft = make('NavArrowLeft', <><path d="M15 6L9 12L15 18" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const ArrowUpRight = make('ArrowUpRight', <><path d="M6.00005 19L19 5.99996M19 5.99996V18.48M19 5.99996H6.52005" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const DataTransferBoth = make('DataTransferBoth', <><path d="M17 20V4M17 4L20 7M17 4L14 7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M7 4V20M7 20L10 17M7 20L4 17" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Activity = make('Activity', <><path d="M3 12H6L9 3L15 21L18 12H21" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const User = make('User', <><path d="M5 20V19C5 15.134 8.13401 12 12 12V12C15.866 12 19 15.134 19 19V20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 12C14.2091 12 16 10.2091 16 8C16 5.79086 14.2091 4 12 4C9.79086 4 8 5.79086 8 8C8 10.2091 9.79086 12 12 12Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const LinkXmark = make('LinkXmark', <><path d="M14 11.9976C14 9.5059 11.683 7 8.85714 7C8.52241 7 7.41904 7.00001 7.14286 7.00001C4.30254 7.00001 2 9.23752 2 11.9976C2 14.376 3.70973 16.3664 6 16.8714C6.36756 16.9525 6.75006 16.9952 7.14286 16.9952" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M16.8571 6.99996C17.2499 6.99996 17.6324 7.04275 18 7.1238C20.2903 7.62881 22 9.61917 22 11.9976C22 13.4395 21.3716 14.7388 20.3664 15.651" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M10.0002 11.9976C10.0002 14.4893 12.3172 16.9952 15.1431 16.9952" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M18 22.2426L20.1213 20.1213M20.1213 20.1213L22.2426 18M20.1213 20.1213L18 18M20.1213 20.1213L22.2426 22.2426" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Xmark = make('Xmark', <><path d="M6.75827 17.2426L12.0009 12M17.2435 6.75736L12.0009 12M12.0009 12L6.75827 6.75736M12.0009 12L17.2435 17.2426" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const Sort = make('Sort', <><path d="M10 14H2" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M8 10H2" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M6 6H2" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M12 18H2" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/><path d="M19 20V4M19 20L22 17M19 20L16 17M19 4L22 7M19 4L16 7" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)
export const BadgeCheck = make('BadgeCheck', <><path d="M10.5213 2.62368C11.3147 1.75255 12.6853 1.75255 13.4787 2.62368L14.4989 3.74391C14.8998 4.18418 15.4761 4.42288 16.071 4.39508L17.5845 4.32435C18.7614 4.26934 19.7307 5.23857 19.6757 6.41554L19.6049 7.92905C19.5771 8.52388 19.8158 9.10016 20.2561 9.50111L21.3763 10.5213C22.2475 11.3147 22.2475 12.6853 21.3763 13.4787L20.2561 14.4989C19.8158 14.8998 19.5771 15.4761 19.6049 16.071L19.6757 17.5845C19.7307 18.7614 18.7614 19.7307 17.5845 19.6757L16.071 19.6049C15.4761 19.5771 14.8998 19.8158 14.4989 20.2561L13.4787 21.3763C12.6853 22.2475 11.3147 22.2475 10.5213 21.3763L9.50111 20.2561C9.10016 19.8158 8.52388 19.5771 7.92905 19.6049L6.41553 19.6757C5.23857 19.7307 4.26934 18.7614 4.32435 17.5845L4.39508 16.071C4.42288 15.4761 4.18418 14.8998 3.74391 14.4989L2.62368 13.4787C1.75255 12.6853 1.75255 11.3147 2.62368 10.5213L3.74391 9.50111C4.18418 9.10016 4.42288 8.52388 4.39508 7.92905L4.32435 6.41553C4.26934 5.23857 5.23857 4.26934 6.41554 4.32435L7.92905 4.39508C8.52388 4.42288 9.10016 4.18418 9.50111 3.74391L10.5213 2.62368Z" stroke="currentColor" strokeWidth="1.5"/><path d="M9 12L11 14L15 10" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"/></>)

const Ring = make('Spinner', <><path d="M12 3a9 9 0 1 0 9 9" stroke="currentColor" strokeLinecap="round" /></>)

/* A ring that turns. Iconoir has no spinner, and a spinner is motion, not a glyph. */
export function Spinner({ className, ...props }: IconProps) {
  return <Ring className={className ? `animate-spin ${className}` : 'animate-spin'} {...props} />
}
