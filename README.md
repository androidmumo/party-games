# 年会小游戏 · Party Games

主持人用一台电脑切换游戏，大屏展示入场二维码、比赛进度和开奖结果，参与者用手机扫码加入。四款游戏共用人员库和获奖中心，支持独立彩排。

| 游戏 | 玩法 | 手机入口 |
| --- | --- | --- |
| 摇一摇 | 限时摇动手机或连点计次 | `/party/game/shake/` |
| 少数派生存 | 每轮在两个选项中争当少数派 | `/party/game/minority/` |
| 芯动三关 | 经营情境限时答题 | `/party/game/xindong/` |
| 三分之二平均数 | 猜最接近全场平均数三分之二的数字 | `/party/game/avg23/` |

## 本地运行

使用 Node.js 24，在仓库根目录运行以下命令。每次执行第二行都会生成新口令。

```sh
npm ci
export STAGE_KEY="$(openssl rand -hex 16)"
printf '本次主持台口令为 %s\n' "$STAGE_KEY"
npm start
```

1. 打开 [主持台](http://localhost:3000/party/console/)，点「口令设置」，输入终端中的口令并保存。仅在可信设备上使用，口令会保存在当前浏览器。
2. 打开 [大屏](http://localhost:3000/party/screen/)，在主持台选择游戏。可先用彩排模式验证流程，彩排数据与正式场隔离。
3. 打开 [手机大厅](http://localhost:3000/party/)。手机扫码联调时，用手机能访问的局域网地址或 HTTPS 域名打开大屏。二维码在浏览器内按当前地址生成，用 localhost 打开时二维码也会指向 localhost。

服务默认监听 3000 端口。必须设置 `STAGE_KEY`。需要逐场分开管理时，可另设 `SHAKE_KEY`、`MINORITY_KEY`、`XINDONG_KEY` 和 `AVG23_KEY`，并在主持台填写本场独立口令。

## Docker Compose 部署

在固定的项目目录执行。首次部署生成一次口令，升级时保留原有的 `.env` 和数据卷。

```sh
umask 077
test -e .env || printf 'STAGE_KEY=%s\n' "$(openssl rand -hex 16)" > .env
export APP_VERSION="$(git rev-parse --short HEAD)"
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:3000/api/health
```

- 从服务器的 `.env` 读取主持台口令。Compose 默认只对宿主机回环地址开放，可用 `PARTY_PORT` 更换宿主机端口。使用 1Panel 等配置 HTTPS 反向代理，将整个域名转发到该端口，保留所有路径。容器化反代需先确认能访问宿主机上游。
- 运行单实例。数据默认写入 `data/`，容器中为挂载到 `/app/data` 的命名卷。升级前备份数据卷，保留同一 Compose 项目名，避免比赛中重启或删除卷。
- 仓库不附带背景音乐。可将有权使用的音频放入数据卷的 `audio/` 子目录，例如 `bgm-idle.mp3`、`bgm-game.mp3` 和 `bgm-draw.mp3`。
- 开场前用真实手机检查扫码、网络和传感器权限，核对奖项、人员库和大屏。限制管理入口访问，避免在代理日志中保留带口令的查询参数。

## 协作

从最新的 `main` 创建功能分支，修改后运行 `npm test`，通过 Pull Request 合并。自动检查包含四场各 500 人的模拟、重启恢复、开奖、导入、彩排和容器启动，不会自动发布到服务器。

- `apps/` 包含各游戏的手机端、内嵌大屏、接口和示例模板。
- `stage/` 包含大厅、主持台和统一大屏，`shared/` 放共享前端资源，`lib/` 放服务端公共逻辑。
- 本仓库公开可见。请只提交虚构示例，勿上传真实名单、获奖记录、私钥、口令、现场截图或服务器配置。提交问题时也请先脱敏。

## 1Panel 手动发布

`main` 每次推送通过测试后，GitHub Actions 会将测试通过的 Linux amd64 镜像作为 GitHub Release 附件发布。Pull Request 只执行测试。发版前核对 Releases 中最新版本的提交号，测试失败时最新可用版本仍为上一版。

已配置的服务器使用 `/opt/party-games` 目录下的 Compose 文件、`.env`、`compose.release.yaml` 和 `scripts/deploy.sh`，反代上游为本机 8080。部署工具和 Compose 配置由管理员单独维护，镜像更新不会覆盖它们。1Panel 的 Shell 任务直接运行以下命令。

```sh
bash /opt/party-games/scripts/deploy.sh
```

- 追加 `--check` 可下载、校验、导入并启动临时容器预检，不切换线上版本。正式执行时已是最新版则跳过。日志只显示版本和状态。
- 在无人参赛的维护窗口执行，先退出彩排并备份数据。游戏进行、暂停或抽奖时脚本会拒绝切换。切换需要短暂重建容器。
- 首次成功切换后可追加 `--rollback` 切回上一次的本地镜像。新版本健康检查失败会尝试自动恢复原镜像。回滚不会还原数据卷，也不替代数据备份。
- 不要在此实例直接运行源码构建命令，以免覆盖已发布的版本。通过 `/api/health` 的 version 核对线上提交。
