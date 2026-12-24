// Isolated Harmonic experiment. Only the two fixed motions below are accepted.
#include <gz/sim/TestFixture.hh>
#include <gz/sim/World.hh>
#include <gz/sim/Model.hh>
#include <gz/sim/Link.hh>
#include <gz/sim/Util.hh>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string>

namespace sim = gz::sim;
using Vec = gz::math::Vector3d;

// One 1 kg, 10 cm cube on a level track. The wall starts at x = 0.65 m.
constexpr auto world = R"(
<sdf version="1.10">
  <world name="bench">
    <physics name="fixed" type="ignored">
      <max_step_size>0.002</max_step_size><real_time_factor>0</real_time_factor>
    </physics>
    <plugin filename="gz-sim-physics-system" name="gz::sim::systems::Physics"/>
    <model name="track"><static>true</static><link name="base">
      <collision name="floor"><pose>0 0 -0.05 0 0 0</pose>
        <geometry><box><size>4 2 0.1</size></box></geometry>
        <surface><friction><ode><mu>0</mu><mu2>0</mu2></ode></friction></surface>
      </collision>
      <collision name="wall"><pose>0.7 0 0.5 0 0 0</pose>
        <geometry><box><size>0.1 2 1</size></box></geometry>
      </collision>
    </link></model>
    <model name="body"><pose>0 0 0.05 0 0 0</pose><link name="cube">
      <inertial><mass>1</mass><inertia>
        <ixx>0.001666667</ixx><iyy>0.001666667</iyy><izz>0.001666667</izz>
      </inertia></inertial>
      <collision name="shape"><geometry><box><size>0.1 0.1 0.1</size></box></geometry></collision>
    </link></model>
  </world>
</sdf>)";

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  const bool pick = std::string(argv[1]) == "pick-and-place";
  if (!pick && std::string(argv[1]) != "navigate") return 2;
  char *end = nullptr;
  const double goal = std::strtod(argv[2], &end);
  if (*end || !std::isfinite(goal) || goal < 0.1 || goal > 0.8) return 2;

  sim::ServerConfig config;
  if (!config.SetSdfString(world)) return 3;
  sim::TestFixture fixture(config);
  sim::Link link;
  Vec pos, vel;
  double peakZ = 0, peakSpeed = 0, minGap = 1;
  int samples = 0;
  bool invalid = false;
  fixture.OnConfigure([&](auto entity, auto, auto &ecm, auto &) {
    const sim::Model body(sim::World(entity).ModelByName(ecm, "body"));
    link = sim::Link(body.LinkByName(ecm, "cube"));
    if (!link.Valid(ecm)) { invalid = true; return; }
    link.EnableVelocityChecks(ecm);
  });
  fixture.OnPreUpdate([&](const auto &info, auto &ecm) {
    if (invalid) return;
    const double t = std::chrono::duration<double>(info.simTime).count();
    // Ideal grasp: lift, translate, lower, then release for 0.5 s of settling.
    if (pick && t >= 3.5) return;
    const auto ramp = [](double x) { return std::clamp(x, 0.0, 1.0); };
    const double x = goal * ramp((t - (pick ? 0.8 : 0.0)) / 1.8);
    const double z = 0.05 + 0.2 * (ramp(t / 0.6) - ramp((t - 2.8) / 0.6));
    const auto p = sim::worldPose(link.Entity(), ecm).Pos();
    const auto v = link.WorldLinearVelocity(ecm).value_or(Vec::Zero);
    const auto force = (Vec(x, 0, z) - p) * 400 - v * 40;
    link.AddWorldForce(ecm, Vec(force.X(), force.Y(), pick ? 9.8 + force.Z() : 0));
  });
  fixture.OnPostUpdate([&](const auto &, const auto &ecm) {
    if (invalid) return;
    const auto velocity = link.WorldLinearVelocity(ecm);
    pos = sim::worldPose(link.Entity(), ecm).Pos();
    if (!velocity || !velocity->IsFinite() || !pos.IsFinite()) { invalid = true; return; }
    vel = *velocity;
    peakZ = std::max(peakZ, pos.Z());
    peakSpeed = std::max(peakSpeed, vel.Length());
    minGap = std::min(minGap, 0.60 - pos.X());
    ++samples;
  });
  fixture.Finalize();
  if (!fixture.Server()->Run(true, 2000, false) || invalid || samples != 2000 || peakSpeed < 0.01) return 3;
  const bool pass = minGap >= 0.02 && peakSpeed <= 0.5 && vel.Length() < 0.01 &&
      pos.Distance(Vec(goal, 0, 0.05)) < 0.005 && (pick ? peakZ >= 0.24 : peakZ <= 0.055);
  std::cout << "{\"outcome\":\"" << (pass ? "pass" : "fail")
            << "\",\"authorizesExecution\":false,\"samples\":" << samples
            << ",\"finalX\":" << pos.X() << ",\"finalZ\":" << pos.Z()
            << ",\"peakZ\":" << peakZ << ",\"peakSpeed\":" << peakSpeed
            << ",\"minGap\":" << minGap << "}\n";
}
