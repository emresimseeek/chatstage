export interface UiRoute {
  view: string;
  channel: string;
  business?: string;
  contact?: string;
}
export declare function parseRoute(hash: string): Required<UiRoute>;
export declare function buildRouteHash(route: UiRoute): string;
