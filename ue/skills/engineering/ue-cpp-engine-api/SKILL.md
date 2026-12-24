---
name: ue-cpp-engine-api
description: 写或改调用 Unreal Engine 引擎 API 的 C++（新调用一个引擎类的函数、加 include、改 Build.cs 依赖、override 引擎虚函数、要同时兼容几个引擎版本）之前，以及编译报「不是成员 / 找不到标识符 / 参数个数不对 / 链接找不到符号」（C2039、C3861、C2065、C2660、C2664、LNK2019、LNK2001）时使用：先按项目用的引擎版本查真实的签名、头文件和模块，再写，不凭记忆写接口名。只在 UE 项目或 UE 插件源码（有 .uproject、.uplugin 或 *.Build.cs）里用；格式规范看 cpp-code-style。
user-invocable: true
compatibility: 离开 Agent 面板也能用；本机要有这个版本引擎的源码或头文件
metadata:
  agent-panel: standalone
---

# UE C++：引擎 API 先查后写

写 UE C++ 最常见的返工是凭记忆写引擎 API：函数名、参数个数和类型、在哪个头文件、属于哪个模块、5.4 和 5.8 之间改没改。每猜错一次就是一整轮编译。这个技能只管「接口对不对」，格式和命名照 `cpp-code-style`。

## 什么时候必须先查

- 第一次在这次改动里调用某个引擎类（`AActor`、`UGameplayStatics`、`FSlateApplication`……）的函数，或者用一个没在本项目里用过的引擎类型。
- 写 `override`：引擎虚函数的签名（参数、`const`）各版本常改。
- 加 `#include`、往 `Build.cs` 加模块依赖。
- 编译报了下面「编译报错时」里的那几类错误。

项目里已经有同样写法、并且能编过的调用，照着它写就行，不用再查一遍。

## 先认准引擎目录

别的版本的签名不算数，所以先确定**这个项目用的引擎**在哪。看 `.uproject` 的 `EngineAssociation`：

| 写的是 | 引擎在哪 |
| --- | --- |
| 版本号（`5.4`） | Launcher 装的：读 `C:\ProgramData\Epic\UnrealEngineLauncher\LauncherInstalled.dat` 里 `AppName` 是 `UE_5.4` 那条的 `InstallLocation`；没有这个文件时看 `C:\Program Files\Epic Games\UE_5.4`（Mac 是 `/Users/Shared/Epic Games/UE_5.4`） |
| `{GUID}` 或自定义名字 | 自己编的源码版：Windows 上 `reg query "HKCU\Software\Epic Games\Unreal Engine\Builds"`，名字对应的值就是目录；Linux 看 `~/.config/Epic/UnrealEngine/Install.ini` |
| 空的 | 项目放在引擎源码树里：从项目往上找有 `Engine/Build/Build.version` 的目录 |

- 找到后读 `<引擎>/Engine/Build/Build.version` 核对主、次版本号。
- 只有 `.uplugin`、没有 `.uproject` 的插件仓库：引擎版本看仓库说明里写的支持范围，本机装了哪几个按上表查。
- 都找不到、或里面没有 `Engine/Source`：请用户说引擎装在哪，或贴出头文件里那几行，不要凭记忆写。

下面说的「引擎源码」都指这个目录。

## 怎么查（按顺序，查到就停）

1. **接了 UEToVS（VS 扩展）的 MCP 时先用它**，它的索引就是这个项目用的引擎：
   - 类有哪些成员和签名 `get_members type_name=AActor`；
   - 函数或类型在哪 `search_symbols query=GetActorBounds scope=all`（默认只查项目，`all` 才包括引擎）；
   - 真实参数表 `go_to_definition symbol=AActor::GetActorBounds kind=declaration`；
   - 该 include 哪个头、Build.cs 加哪个模块 `suggest_include type=UUserWidget`，模块依赖 `get_module_info`。
2. **没接就在引擎源码里按文本搜，只搜头文件、限定目录**，不从引擎根目录起扫：
   - 先找声明在哪个头：`rg -n "class .*\bUUserWidget\b[^;]*$" -g "*.h" <引擎>/Engine/Source/Runtime`，没有再看 `Source/Editor`、`Source/Developer`、`Engine/Plugins`；
   - 再在那个头文件里搜函数名，把声明整句读完：参数、`const`、默认值、上面一行的 `UE_DEPRECATED`；自己没有就顺着基类找。
   - **include 写法**：头文件路径里 `Public/` 或 `Classes/` 后面那一段（`Runtime/UMG/Public/Blueprint/UserWidget.h` → `"Blueprint/UserWidget.h"`）；`Private/` 下的头不能用。
   - **模块名**：头文件往上最近的那个 `*.Build.cs` 的文件名，加进自己模块 `Build.cs` 的依赖。自己的 `.h` 里用到就放 `PublicDependencyModuleNames`，只在 `.cpp` 里用放 `PrivateDependencyModuleNames`。
3. **类在引擎插件里**（`<引擎>/Engine/Plugins/...`）：除了 Build.cs，还要在 `.uproject` 或自己的 `.uplugin` 里启用、依赖那个插件。

查到以后，回复里写一行「查过：`<类::函数>` 在 `<头文件>`，签名 `<签名>`」，评审和后面接手的不用再查。

## 要兼容几个引擎版本时

项目（或插件）要同时支持几个引擎版本时（例如同时支持 5.4 和 5.8）：

- **每个版本的头文件都查**：在本机装的每个版本的源码里各查一次；本机没装的版本查不到就说明，并在提交说明里写清「只在 X 版本上查过」。
- 两边签名不一样时，差异**只写在 `<插件或模块>Compat.h`**：用 `ENGINE_MAJOR_VERSION` / `ENGINE_MINOR_VERSION` 或 `UE_VERSION_NEWER_THAN` / `UE_VERSION_OLDER_THAN` 包成自己的宏或内联函数，业务代码只调它。Build.cs 里按 `Target.Version` 判断。
- 默认写较老那个版本的写法；新版本才有的接口只在查过那个版本的头文件后用，中间版本不猜。
- 新版本标了 `UE_DEPRECATED` 的旧接口：先查新版本推荐的替代写法，两边都能编的用同一份，不能的放进 Compat.h。

## 编译报错时

| 报错 | 意思 | 先做什么 |
| --- | --- | --- |
| C2039 `'X': is not a member of 'Y'`（clang：`no member named 'X' in 'Y'`） | Y 上没有叫 X 的成员：名字记错、在基类或别的类上、这个版本改名了 | 列出 Y 的成员，或读 Y 的头文件和基类 |
| C3861 / C2065 `identifier not found` / `undeclared identifier`（clang：`use of undeclared identifier`） | 名字没声明：少了 include，或者根本没有这个函数 | 在引擎源码里找它的声明，找到了补 include，没有就是名字错了 |
| C2660 `function does not take N arguments`、C2664 `cannot convert argument`（clang：`no matching function for call`） | 参数个数或类型对不上 | 读声明，看真实参数表 |
| LNK2019 / LNK2001 `unresolved external symbol`（clang：`undefined reference`） | 头文件找到了，但链接不到：Build.cs 少了模块依赖，或者那个函数没导出（类和函数上都没有 `XXX_API`，只能在它自己的模块里用） | 查头文件属于哪个模块，补依赖；没导出的换一个导出的接口 |

**不要换个名字、加个参数再编一次碰运气**：先查到真实签名，再一次改对。查不到就停下来告诉用户缺什么。

## 不要做的

- 不要从网上、别的引擎版本或记忆里抄签名：以项目用的那个引擎源码为准。
- 不要为了绕开编译错误改引擎源码、复制引擎的私有实现、或者用 `#pragma` / 强转把签名硬凑上。
- 不要把版本判断散在业务代码里（写进 Compat.h）。
