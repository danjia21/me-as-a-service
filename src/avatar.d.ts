declare module "@portrait" {
  const url: string;
  export default url;
}
declare module "@renderer" {
  export function createAvatar(canvas: OffscreenCanvas): Promise<{
    render(frame: import("./meeting/avatar.worker").AvatarFrame): void;
  }>;
}
