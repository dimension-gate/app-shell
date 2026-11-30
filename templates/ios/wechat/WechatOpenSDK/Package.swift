// swift-tools-version:5.9
// 微信开放 SDK（不含支付，App Store 内数字商品不能走微信支付）。二进制由 SPM 从腾讯官方地址下载，校验和钉死。
// 由 app-shell 的 wechat 能力组拷进生成的工程（ios/appshell-packages/WechatOpenSDK），不要手改生成物。
import PackageDescription

let package = Package(
    name: "WechatOpenSDK",
    platforms: [.iOS(.v15)],
    products: [.library(name: "WechatOpenSDK", type: .static, targets: ["WechatOpenSDKWrapper"])],
    targets: [
        .target(
            name: "WechatOpenSDKWrapper",
            dependencies: ["WechatOpenSDK"],
            linkerSettings: [.linkedLibrary("c++")]
        ),
        .binaryTarget(
            name: "WechatOpenSDK",
            url: "https://dldir1.qq.com/WechatWebDev/opensdk/XCFramework/OpenSDK2.0.9_NoPay.zip",
            checksum: "ae8c7e847d83997f38891e27ad6bed98dd50d638a00ef2ec0890d4e9ac748f83"
        ),
    ]
)
