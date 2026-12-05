const icon = new URL("../assets/app-icon.png", import.meta.url).href;

interface AppIconProps {
  size: number;
  className?: string;
}

export function AppIcon({ size, className }: AppIconProps): React.JSX.Element {
  return <span aria-hidden="true" className={`app-icon${className ? ` ${className}` : ""}`} style={{ width:size, height:size }}>
    <span className="app-icon-art">
      <img src={icon} width={size} height={size} alt="" draggable={false} />
    </span>
  </span>;
}
