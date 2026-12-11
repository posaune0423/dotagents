// render.ts inlines these as data URLs (its inline-images plugin), so an import is the image itself.
declare module "*.svg" {
  const url: string
  export default url
}
declare module "*.png" {
  const url: string
  export default url
}
