#if canImport(GuteMusikEngine)
import SwiftUI
import WebKit

/// Shows Spotify's sign-in page and catches its redirect to GuteMusik's loopback
/// address, so nothing has to listen on that port.
struct SpotifySignInWebView: UIViewRepresentable {
    let url: URL
    let redirectURI: String
    let onRedirect: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(redirectURI: redirectURI, onRedirect: onRedirect) }

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let redirect: URLComponents?
        let onRedirect: (URL) -> Void
        private var done = false

        init(redirectURI: String, onRedirect: @escaping (URL) -> Void) {
            redirect = URLComponents(string: redirectURI)
            self.onRedirect = onRedirect
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = navigationAction.request.url,
                  let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let redirect,
                  parts.host == redirect.host, parts.port == redirect.port, parts.path == redirect.path
            else { return .allow }
            if !done {
                done = true
                onRedirect(url)
            }
            return .cancel
        }
    }
}
#endif
